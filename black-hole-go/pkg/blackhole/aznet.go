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
	return net, nil
}

const netN = BoardRows // spatial side; valid only when BoardRows == 6

// conv3x3 applies a padding-1 3x3 conv followed by ReLU. in/out are [C][netN*netN].
func conv3x3ReLU(in [][]float32, w, bias netTensor) [][]float32 {
	cout := w.dims[0]
	cin := w.dims[1]
	out := make([][]float32, cout)
	for oc := 0; oc < cout; oc++ {
		o := make([]float32, netN*netN)
		b := bias.data[oc]
		for oh := 0; oh < netN; oh++ {
			for ow := 0; ow < netN; ow++ {
				sum := b
				for ic := 0; ic < cin; ic++ {
					base := ((oc*cin + ic) * 3) * 3
					plane := in[ic]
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
							sum += plane[ih*netN+iw] * w.data[base+kh*3+kw]
						}
					}
				}
				if sum < 0 {
					sum = 0
				}
				o[oh*netN+ow] = sum
			}
		}
		out[oc] = o
	}
	return out
}

// conv1x1 applies a 1x1 conv (cin -> 1) with no activation, returning [netN*netN].
func conv1x1To1(in [][]float32, w, bias netTensor) []float32 {
	cin := w.dims[1]
	out := make([]float32, netN*netN)
	b := bias.data[0]
	for p := 0; p < netN*netN; p++ {
		sum := b
		for ic := 0; ic < cin; ic++ {
			sum += in[ic][p] * w.data[ic]
		}
		out[p] = sum
	}
	return out
}

// Forward runs the net on board b, returning raw policy logits per cell (index
// 0..CellCount-1, in cell order) and the tanh value in [-1,1] from the
// perspective of the player to move. It allocates per call; the MCTS caller
// invokes it once per expanded node.
func (net *AZNet) Forward(b *MutableBoard) (policy [CellCount]float32, value float32) {
	obs := make([]float32, ObsSize)
	EncodeObsV0(b, obs)

	// Reshape obs into [ObsPlanes][netN*netN].
	in := make([][]float32, ObsPlanes)
	for c := 0; c < ObsPlanes; c++ {
		in[c] = obs[c*netN*netN : (c+1)*netN*netN]
	}

	h := conv3x3ReLU(in, net.t["conv1.weight"], net.t["conv1.bias"])
	h = conv3x3ReLU(h, net.t["conv2.weight"], net.t["conv2.bias"])
	h = conv3x3ReLU(h, net.t["conv3.weight"], net.t["conv3.bias"])

	// Policy head: 1x1 conv -> spatial logits, gather the CellCount valid cells.
	pspatial := conv1x1To1(h, net.t["policy.weight"], net.t["policy.bias"])
	for i := 0; i < CellCount; i++ {
		row, col := rowColOfCell(i)
		policy[i] = pspatial[row*netN+col]
	}

	// Value head: 1x1 conv -> ReLU -> flatten(36) -> fc1 -> ReLU -> fc2 -> tanh.
	vspatial := conv1x1To1(h, net.t["value_conv.weight"], net.t["value_conv.bias"])
	for i := range vspatial {
		if vspatial[i] < 0 {
			vspatial[i] = 0
		}
	}
	fc1w := net.t["value_fc1.weight"] // [hid][inDim]
	fc1b := net.t["value_fc1.bias"]
	hidDim := fc1w.dims[0] // value-head width, independent of trunk width
	inDim := fc1w.dims[1]
	hid := make([]float32, hidDim)
	for o := 0; o < hidDim; o++ {
		sum := fc1b.data[o]
		row := o * inDim
		for i := 0; i < inDim; i++ {
			sum += vspatial[i] * fc1w.data[row+i]
		}
		if sum < 0 {
			sum = 0
		}
		hid[o] = sum
	}
	fc2w := net.t["value_fc2.weight"] // [1][hid]
	fc2b := net.t["value_fc2.bias"]
	sum := fc2b.data[0]
	for i := 0; i < hidDim; i++ {
		sum += hid[i] * fc2w.data[i]
	}
	value = float32(math.Tanh(float64(sum)))
	return policy, value
}
