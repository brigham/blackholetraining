package blackhole

// Hand-written forward pass for the MCTS policy/value net, mirroring the PyTorch
// model black_hole/az_net.py:AZNet. Running inference here (rather than via an
// ONNX runtime) keeps the net inside the existing solver WASM: no extra
// multi-MB JS runtime is shipped, and the MCTS loop stays synchronous.
//
// The net is only meaningful for the 6-row game (weights are shaped 23x6x6);
// DefaultNet returns nil under any other BoardRows so callers fall back to
// rollouts. Weights are embedded from weights/aznet.bhn (see save_bhn / this
// file's parser for the format).

import (
	_ "embed"
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"sync"
)

//go:embed weights/aznet.bhn
var embeddedNetBytes []byte

// AZValueScale normalizes an exact P1-margin into the net's [-1,1] value range.
// It MUST match black_hole/az_net.py:VALUE_SCALE so that, in net-guided MCTS,
// exact endgame-solver leaves and net-estimated leaves live in one comparable
// value space.
const AZValueScale = 8.0

// azNormalize maps a raw mover-perspective margin into [-1,1] to match net
// values (used only in net-guided MCTS).
func azNormalize(rawMoverMargin float64) float64 {
	v := rawMoverMargin / AZValueScale
	if v > 1 {
		return 1
	}
	if v < -1 {
		return -1
	}
	return v
}

type netTensor struct {
	dims []int
	data []float32
}

func (t netTensor) size() int {
	n := 1
	for _, d := range t.dims {
		n *= d
	}
	return n
}

// AZNet holds the parsed weights and the trunk width inferred from them.
type AZNet struct {
	t  map[string]netTensor
	ch int // conv channel width

	// Weights repacked at parse time for the channel-last forward pass.
	convs      [3]packedConv
	policyW    []float32 // [ch]
	policyB    float32
	valueConvW []float32 // [ch]
	valueConvB float32
	scratch    sync.Pool // *netScratch; Forward is called concurrently
}

// packedConv is a 3x3 padding-1 conv with weights laid out [kh*3+kw][cin][cout]
// so the innermost loop runs over contiguous output channels.
type packedConv struct {
	cin, cout int
	w         []float32
	b         []float32
}

// netScratch holds one Forward call's activations (channel-last: [pos][ch]).
type netScratch struct {
	obs  []float32 // plane-major, ObsSize
	a, b []float32 // ping-pong activations, netN*netN*max(ObsPlanes, ch)
	hid  []float32
}

var (
	defaultNetOnce sync.Once
	defaultNet     *AZNet
)

// DefaultNet returns the embedded net, or nil if it cannot be used (non-6-row
// build, or malformed weights). It is parsed once and shared read-only.
func DefaultNet() *AZNet {
	defaultNetOnce.Do(func() {
		if BoardRows != 6 {
			return
		}
		n, err := ParseNet(embeddedNetBytes)
		if err == nil {
			defaultNet = n
		}
	})
	return defaultNet
}

// LoadNetFile parses a '.bhn' file from disk. Tools use this (via a -weights
// flag) to run a net other than the embedded one, so the self-play iteration
// loop doesn't need a Go rebuild between weight updates.
func LoadNetFile(path string) (*AZNet, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return ParseNet(b)
}

// ParseNet reads the '.bhn' weight format written by az_net.save_bhn.
func ParseNet(b []byte) (*AZNet, error) {
	if len(b) < 8 || string(b[:4]) != "BHN1" {
		return nil, fmt.Errorf("aznet: bad magic")
	}
	pos := 4
	rd32 := func() (int, bool) {
		if pos+4 > len(b) {
			return 0, false
		}
		v := int(int32(binary.LittleEndian.Uint32(b[pos:])))
		pos += 4
		return v, true
	}
	count, ok := rd32()
	if !ok {
		return nil, fmt.Errorf("aznet: truncated header")
	}
	tensors := make(map[string]netTensor, count)
	for i := 0; i < count; i++ {
		nameLen, ok := rd32()
		if !ok || pos+nameLen > len(b) {
			return nil, fmt.Errorf("aznet: truncated name")
		}
		name := string(b[pos : pos+nameLen])
		pos += nameLen
		ndim, ok := rd32()
		if !ok || ndim < 0 || ndim > 8 {
			return nil, fmt.Errorf("aznet: bad ndim for %q", name)
		}
		dims := make([]int, ndim)
		size := 1
		for d := 0; d < ndim; d++ {
			dv, ok := rd32()
			if !ok {
				return nil, fmt.Errorf("aznet: truncated dims for %q", name)
			}
			dims[d] = dv
			size *= dv
		}
		if pos+4*size > len(b) {
			return nil, fmt.Errorf("aznet: truncated data for %q", name)
		}
		data := make([]float32, size)
		for j := 0; j < size; j++ {
			data[j] = math.Float32frombits(binary.LittleEndian.Uint32(b[pos:]))
			pos += 4
		}
		tensors[name] = netTensor{dims: dims, data: data}
	}

	net := &AZNet{t: tensors}
	w, ok := tensors["conv1.weight"]
	if !ok || len(w.dims) != 4 {
		return nil, fmt.Errorf("aznet: missing conv1.weight")
	}
	net.ch = w.dims[0]
	for _, name := range []string{
		"conv1.weight", "conv1.bias", "conv2.weight", "conv2.bias",
		"conv3.weight", "conv3.bias", "policy.weight", "policy.bias",
		"value_conv.weight", "value_conv.bias",
		"value_fc1.weight", "value_fc1.bias", "value_fc2.weight", "value_fc2.bias",
	} {
		if _, ok := tensors[name]; !ok {
			return nil, fmt.Errorf("aznet: missing tensor %q", name)
		}
	}
	if err := net.pack(); err != nil {
		return nil, err
	}
	return net, nil
}

const netN = BoardRows // spatial side; valid only when BoardRows == 6

// pack repacks the conv/head weights for the channel-last forward pass.
func (net *AZNet) pack() error {
	cin := ObsPlanes
	for i, name := range []string{"conv1", "conv2", "conv3"} {
		w, b := net.t[name+".weight"], net.t[name+".bias"]
		if len(w.dims) != 4 || w.dims[1] != cin || w.dims[2] != 3 || w.dims[3] != 3 || w.dims[0] != net.ch {
			return fmt.Errorf("aznet: %s.weight has shape %v", name, w.dims)
		}
		cout := w.dims[0]
		pw := make([]float32, 9*cin*cout)
		for oc := 0; oc < cout; oc++ {
			for ic := 0; ic < cin; ic++ {
				for k := 0; k < 9; k++ {
					pw[(k*cin+ic)*cout+oc] = w.data[(oc*cin+ic)*9+k]
				}
			}
		}
		net.convs[i] = packedConv{cin: cin, cout: cout, w: pw, b: b.data}
		cin = cout
	}
	net.policyW, net.policyB = net.t["policy.weight"].data, net.t["policy.bias"].data[0]
	net.valueConvW, net.valueConvB = net.t["value_conv.weight"].data, net.t["value_conv.bias"].data[0]
	if len(net.policyW) != net.ch || len(net.valueConvW) != net.ch {
		return fmt.Errorf("aznet: head width mismatch")
	}
	act := netN * netN * max(ObsPlanes, net.ch)
	hid := net.t["value_fc1.weight"].dims[0]
	net.scratch.New = func() any {
		return &netScratch{
			obs: make([]float32, ObsSize),
			a:   make([]float32, act),
			b:   make([]float32, act),
			hid: make([]float32, hid),
		}
	}
	return nil
}

// apply runs the conv + ReLU from channel-last in ([pos][cin]) into out
// ([pos][cout]). Zero inputs are skipped: the first layer's one-hot input is
// almost all zeros, and ReLU zeroes a large share of later activations.
func (c *packedConv) apply(in, out []float32) {
	cin, cout := c.cin, c.cout
	for oh := 0; oh < netN; oh++ {
		for ow := 0; ow < netN; ow++ {
			o := out[(oh*netN+ow)*cout : (oh*netN+ow+1)*cout]
			copy(o, c.b)
			for kh := 0; kh < 3; kh++ {
				ih := oh + kh - 1
				if ih < 0 || ih >= netN {
					continue
				}
				for kw := 0; kw < 3; kw++ {
					iw := ow + kw - 1
					if iw < 0 || iw >= netN {
						continue
					}
					x := in[(ih*netN+iw)*cin : (ih*netN+iw+1)*cin]
					wk := c.w[(kh*3+kw)*cin*cout : (kh*3+kw+1)*cin*cout]
					for ic, xv := range x {
						if xv == 0 {
							continue
						}
						axpy(o, xv, wk[ic*cout:(ic+1)*cout])
					}
				}
			}
			for i, v := range o {
				if v < 0 {
					o[i] = 0
				}
			}
		}
	}
}

// axpy computes o += a*w.
func axpy(o []float32, a float32, w []float32) {
	w = w[:len(o)]
	i := 0
	for ; i+4 <= len(o); i += 4 {
		o[i] += a * w[i]
		o[i+1] += a * w[i+1]
		o[i+2] += a * w[i+2]
		o[i+3] += a * w[i+3]
	}
	for ; i < len(o); i++ {
		o[i] += a * w[i]
	}
}

// dot returns b + sum(x*w).
func dot(x, w []float32, b float32) float32 {
	w = w[:len(x)]
	sum := b
	for i, v := range x {
		sum += v * w[i]
	}
	return sum
}

// Forward runs the net on board b, returning raw policy logits per cell (index
// 0..CellCount-1, in cell order) and the tanh value in [-1,1] from the
// perspective of the player to move. Safe for concurrent use.
func (net *AZNet) Forward(b *MutableBoard) (policy [CellCount]float32, value float32) {
	s := net.scratch.Get().(*netScratch)
	defer net.scratch.Put(s)

	// Encode plane-major, then transpose to channel-last [pos][plane].
	EncodeObsV0(b, s.obs)
	const area = netN * netN
	in := s.a[:area*ObsPlanes]
	for c := 0; c < ObsPlanes; c++ {
		for p := 0; p < area; p++ {
			in[p*ObsPlanes+c] = s.obs[c*area+p]
		}
	}

	ch := net.ch
	h1, h2 := s.b[:area*ch], s.a[:area*ch]
	net.convs[0].apply(in, h1)
	net.convs[1].apply(h1, h2)
	net.convs[2].apply(h2, h1)
	h := h1

	// Policy head: 1x1 conv -> spatial logits, gather the CellCount valid cells.
	for i := 0; i < CellCount; i++ {
		row, col := rowColOfCell(i)
		p := row*netN + col
		policy[i] = dot(h[p*ch:(p+1)*ch], net.policyW, net.policyB)
	}

	// Value head: 1x1 conv -> ReLU -> flatten(36) -> fc1 -> ReLU -> fc2 -> tanh.
	var vspatial [area]float32
	for p := range vspatial {
		if v := dot(h[p*ch:(p+1)*ch], net.valueConvW, net.valueConvB); v > 0 {
			vspatial[p] = v
		}
	}
	fc1w := net.t["value_fc1.weight"] // [hid][inDim]
	fc1b := net.t["value_fc1.bias"]
	hidDim, inDim := fc1w.dims[0], fc1w.dims[1]
	hid := s.hid[:hidDim]
	for o := range hid {
		v := dot(vspatial[:inDim], fc1w.data[o*inDim:(o+1)*inDim], fc1b.data[o])
		hid[o] = max(v, 0)
	}
	fc2 := net.t["value_fc2.weight"]
	sum := dot(hid, fc2.data, net.t["value_fc2.bias"].data[0])
	value = float32(math.Tanh(float64(sum)))
	return policy, value
}
