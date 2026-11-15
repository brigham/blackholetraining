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

// AlphaHole: the net trained from scratch by self-play alone (black-hole-py/
// ALPHAHOLE_PLAN.md). Its value head was trained on
// tanh(margin/AlphaHoleValueScale) targets, so search with it must set
// MCTSConfig.NetValueTanh and NetValueScale = AlphaHoleValueScale.
//
//go:embed weights/alphahole.bhn
var embeddedAlphaHoleBytes []byte

// AlphaHole v2 (shown as "AlphaVoid II"): run r4 gen 30, a res4x48-v8-o2
// residual tower trained the same way as AlphaHole (ALPHAHOLE_PLAN.md, "v2
// r4"). Same value map as AlphaHole: NetValueTanh, AlphaHoleValueScale.
//
//go:embed weights/alphahole2.bhn
var embeddedAlphaHole2Bytes []byte

// AlphaHoleValueScale is the margin scale the embedded AlphaHole net was
// trained with (run x3, --vscale 2: nearly a win/draw/loss value).
const AlphaHoleValueScale = 2.0

// AZValueScale normalizes an exact P1-margin into the net's [-1,1] value range.
// It MUST match black_hole/az_net.py:VALUE_SCALE so that, in net-guided MCTS,
// exact endgame-solver leaves and net-estimated leaves live in one comparable
// value space.
const AZValueScale = 8.0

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

// AZNet holds the parsed weights and the trunk shape inferred from them. Two
// trunk shapes are supported, told apart by tensor names (see az_net.py):
//
//	plain     conv1..conv3, each 3x3 + ReLU (the shipped AZNet)
//	residual  stem (3x3 + ReLU), then blocks.i.{c1,c2}: h = relu(h + c2(relu(c1(h))))
type AZNet struct {
	t        map[string]netTensor
	ch       int  // conv channel width
	planes   int  // input planes: ObsPlanes (v0), ObsPlanesV1, or ObsPlanesV2
	residual bool // stem + residual blocks (AZResNet) rather than plain conv1..3

	// Weights repacked at parse time for the channel-last forward pass, in
	// trunk order: plain = conv1..3; residual = stem, then c1, c2 per block.
	convs      []packedConv
	policyW    []float32 // [ch]
	policyB    float32
	valueCh    int       // value-head 1x1 conv width (1 for the shipped net)
	valueConvW []float32 // [valueCh][ch]
	valueConvB []float32 // [valueCh]
	wdlW       []float32 // [3][hid] optional win/draw/loss head off value_fc1 (nil if absent)
	wdlB       []float32 // [3]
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
	obs     []float32 // plane-major, up to ObsSizeV1
	a, b, c []float32 // rotating activations, netN*netN*max(planes, ch)
	vspat   []float32 // value-head conv output, PyTorch flatten order [vc][pos]
	hid     []float32
	nz      nonzeros
}

// nonzeros lists, per input position, the channels with nonzero activation as
// (ic*cout weight-row offset, value) pairs, so each conv layer extracts its
// input's sparsity once instead of testing every input for every output.
type nonzeros struct {
	off []int32   // [pos][cin] (first cnt[pos] valid)
	val []float32 // [pos][cin]
	cnt [netN * netN]int
}

// convTap is one in-bounds 3x3 neighbor of an output position.
type convTap struct{ q, k int } // input position, kernel index kh*3+kw

// convTaps[p] lists output position p's in-bounds taps (padding-1 conv).
var convTaps = func() (t [netN * netN][]convTap) {
	for oh := 0; oh < netN; oh++ {
		for ow := 0; ow < netN; ow++ {
			for kh := 0; kh < 3; kh++ {
				for kw := 0; kw < 3; kw++ {
					ih, iw := oh+kh-1, ow+kw-1
					if ih >= 0 && ih < netN && iw >= 0 && iw < netN {
						t[oh*netN+ow] = append(t[oh*netN+ow], convTap{ih*netN + iw, kh*3 + kw})
					}
				}
			}
		}
	}
	return t
}()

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

var (
	alphaHoleNetOnce sync.Once
	alphaHoleNet     *AZNet
)

// AlphaHoleNet returns the embedded AlphaHole self-play net, or nil if it
// cannot be used (non-6-row build, or malformed weights). Search with it
// should set MCTSConfig.NetValueTanh and NetValueScale (see
// embeddedAlphaHoleBytes).
func AlphaHoleNet() *AZNet {
	alphaHoleNetOnce.Do(func() {
		if BoardRows != 6 {
			return
		}
		n, err := ParseNet(embeddedAlphaHoleBytes)
		if err == nil {
			alphaHoleNet = n
		}
	})
	return alphaHoleNet
}

var (
	alphaHole2NetOnce sync.Once
	alphaHole2Net     *AZNet
)

// AlphaHole2Net returns the embedded AlphaHole v2 net (see
// embeddedAlphaHole2Bytes), or nil if it cannot be used. Search with it like
// AlphaHoleNet.
func AlphaHole2Net() *AZNet {
	alphaHole2NetOnce.Do(func() {
		if BoardRows != 6 {
			return
		}
		n, err := ParseNet(embeddedAlphaHole2Bytes)
		if err == nil {
			alphaHole2Net = n
		}
	})
	return alphaHole2Net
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
	convNames := []string{"conv1", "conv2", "conv3"}
	if _, ok := tensors["stem.weight"]; ok {
		net.residual = true
		convNames = []string{"stem"}
		for i := 0; ; i++ {
			c1 := fmt.Sprintf("blocks.%d.c1", i)
			if _, ok := tensors[c1+".weight"]; !ok {
				break
			}
			convNames = append(convNames, c1, fmt.Sprintf("blocks.%d.c2", i))
		}
	}
	w, ok := tensors[convNames[0]+".weight"]
	if !ok || len(w.dims) != 4 {
		return nil, fmt.Errorf("aznet: missing %s.weight", convNames[0])
	}
	net.ch = w.dims[0]
	net.planes = w.dims[1]
	if net.planes != ObsPlanes && net.planes != ObsPlanesV1 && net.planes != ObsPlanesV2 {
		return nil, fmt.Errorf("aznet: %s.weight has %d input planes, want %d, %d, or %d",
			convNames[0], net.planes, ObsPlanes, ObsPlanesV1, ObsPlanesV2)
	}
	required := []string{
		"policy.weight", "policy.bias", "value_conv.weight", "value_conv.bias",
		"value_fc1.weight", "value_fc1.bias", "value_fc2.weight", "value_fc2.bias",
	}
	for _, c := range convNames {
		required = append(required, c+".weight", c+".bias")
	}
	for _, name := range required {
		if _, ok := tensors[name]; !ok {
			return nil, fmt.Errorf("aznet: missing tensor %q", name)
		}
	}
	if err := net.pack(convNames); err != nil {
		return nil, err
	}
	return net, nil
}

const netN = BoardRows // spatial side; valid only when BoardRows == 6

// pack repacks the conv/head weights for the channel-last forward pass.
func (net *AZNet) pack(convNames []string) error {
	cin := net.planes
	net.convs = make([]packedConv, len(convNames))
	for i, name := range convNames {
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
	vw := net.t["value_conv.weight"]
	net.valueCh = vw.dims[0]
	net.valueConvW, net.valueConvB = vw.data, net.t["value_conv.bias"].data
	if len(net.policyW) != net.ch || len(net.valueConvW) != net.valueCh*net.ch ||
		len(net.valueConvB) != net.valueCh {
		return fmt.Errorf("aznet: head width mismatch")
	}
	act := netN * netN * max(net.planes, net.ch)
	fc1 := net.t["value_fc1.weight"]
	if len(fc1.dims) != 2 || fc1.dims[1] != net.valueCh*netN*netN {
		return fmt.Errorf("aznet: value_fc1.weight has shape %v, want [*, %d]", fc1.dims, net.valueCh*netN*netN)
	}
	hid := fc1.dims[0]
	if w, ok := net.t["value_wdl.weight"]; ok {
		b, ok := net.t["value_wdl.bias"]
		if !ok || len(w.dims) != 2 || w.dims[0] != 3 || w.dims[1] != hid || len(b.data) != 3 {
			return fmt.Errorf("aznet: value_wdl has shape %v, want [3, %d] + bias", w.dims, hid)
		}
		net.wdlW, net.wdlB = w.data, b.data
	}
	net.scratch.New = func() any {
		return &netScratch{
			obs: make([]float32, ObsSizeV2),
			a:   make([]float32, act),
			b:   make([]float32, act),
			c:   make([]float32, act),
			nz: nonzeros{
				off: make([]int32, act),
				val: make([]float32, act),
			},
			vspat: make([]float32, net.valueCh*netN*netN),
			hid:   make([]float32, hid),
		}
	}
	return nil
}

// apply runs the conv + ReLU from channel-last in ([pos][cin]) into out
// ([pos][cout]), adding skip ([pos][cout], may be nil) before the ReLU for a
// residual connection. Zero inputs are skipped: the first layer's one-hot input
// is almost all zeros, and ReLU zeroes a large share of later activations.
func (c *packedConv) apply(in, out, skip []float32, nz *nonzeros) {
	if c.cout%8 == 0 {
		c.apply8(in, out, skip, nz)
		return
	}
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
			if skip != nil {
				sk := skip[(oh*netN+ow)*cout : (oh*netN+ow+1)*cout]
				sk = sk[:len(o)]
				for i := range o {
					o[i] += sk[i]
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

// apply8 is apply for cout a multiple of 8: each output position accumulates
// 8 output channels at a time in registers over the nonzero inputs of its taps,
// loading each weight once and storing each output once.
func (c *packedConv) apply8(in, out, skip []float32, nz *nonzeros) {
	cin, cout := c.cin, c.cout
	for q := 0; q < netN*netN; q++ {
		x := in[q*cin : (q+1)*cin]
		off, val := nz.off[q*cin:(q+1)*cin], nz.val[q*cin:(q+1)*cin]
		n := 0
		for ic, xv := range x {
			if xv != 0 {
				off[n], val[n] = int32(ic*cout), xv
				n++
			}
		}
		nz.cnt[q] = n
	}
	w := c.w
	for p := 0; p < netN*netN; p++ {
		o := out[p*cout : (p+1)*cout]
		for ob := 0; ob < cout; ob += 8 {
			b := c.b[ob : ob+8]
			a0, a1, a2, a3, a4, a5, a6, a7 := b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]
			for _, t := range convTaps[p] {
				base := t.k*cin*cout + ob
				n := nz.cnt[t.q]
				off, val := nz.off[t.q*cin:t.q*cin+n], nz.val[t.q*cin:t.q*cin+n]
				for j, xv := range val {
					i := base + int(off[j])
					wr := w[i : i+8 : i+8]
					a0 += xv * wr[0]
					a1 += xv * wr[1]
					a2 += xv * wr[2]
					a3 += xv * wr[3]
					a4 += xv * wr[4]
					a5 += xv * wr[5]
					a6 += xv * wr[6]
					a7 += xv * wr[7]
				}
			}
			r := o[ob : ob+8 : ob+8]
			r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7] = a0, a1, a2, a3, a4, a5, a6, a7
		}
		if skip != nil {
			sk := skip[p*cout : (p+1)*cout]
			sk = sk[:len(o)]
			for i := range o {
				o[i] += sk[i]
			}
		}
		for i, v := range o {
			if v < 0 {
				o[i] = 0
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

// HasWDL reports whether the net has a win/draw/loss value head.
func (net *AZNet) HasWDL() bool { return net.wdlW != nil }

// Forward runs the net on board b, returning raw policy logits per cell (index
// 0..CellCount-1, in cell order) and the tanh value in [-1,1] from the
// perspective of the player to move. Safe for concurrent use.
func (net *AZNet) Forward(b *MutableBoard) (policy [CellCount]float32, value float32) {
	policy, value, _ = net.ForwardWDL(b)
	return policy, value
}

// ForwardWDL is Forward plus the win/draw/loss head's probabilities (mover's
// perspective; all zero if the net has no WDL head).
func (net *AZNet) ForwardWDL(b *MutableBoard) (policy [CellCount]float32, value float32, wdl [3]float32) {
	s := net.scratch.Get().(*netScratch)
	defer net.scratch.Put(s)

	// Encode plane-major, then transpose to channel-last [pos][plane].
	planes := net.planes
	switch planes {
	case ObsPlanesV2:
		EncodeObsV2(b, s.obs)
	case ObsPlanesV1:
		EncodeObsV1(b, s.obs)
	default:
		EncodeObsV0(b, s.obs)
	}
	const area = netN * netN
	in := s.a[:area*planes]
	for c := 0; c < planes; c++ {
		for p := 0; p < area; p++ {
			in[p*planes+c] = s.obs[c*area+p]
		}
	}

	ch := net.ch
	x, y, z := s.b[:area*ch], s.c[:area*ch], s.a[:area*ch]
	net.convs[0].apply(in, x, nil, &s.nz) // conv1 or stem; `in` (s.a) is free after this
	if net.residual {
		for i := 1; i+1 < len(net.convs); i += 2 {
			net.convs[i].apply(x, y, nil, &s.nz) // c1
			net.convs[i+1].apply(y, z, x, &s.nz) // c2 + skip
			x, z = z, x
		}
	} else {
		for _, c := range net.convs[1:] {
			c.apply(x, y, nil, &s.nz)
			x, y = y, x
		}
	}
	h := x

	// Policy head: 1x1 conv -> spatial logits, gather the CellCount valid cells.
	for i := 0; i < CellCount; i++ {
		row, col := rowColOfCell(i)
		p := row*netN + col
		policy[i] = dot(h[p*ch:(p+1)*ch], net.policyW, net.policyB)
	}

	// Value head: 1x1 conv (valueCh) -> ReLU -> flatten(valueCh*36, channel-major
	// like PyTorch) -> fc1 -> ReLU -> fc2 -> tanh.
	vspatial := s.vspat
	for vc := 0; vc < net.valueCh; vc++ {
		w, b := net.valueConvW[vc*ch:(vc+1)*ch], net.valueConvB[vc]
		for p := 0; p < area; p++ {
			vspatial[vc*area+p] = max(dot(h[p*ch:(p+1)*ch], w, b), 0)
		}
	}
	fc1w := net.t["value_fc1.weight"] // [hid][inDim], inDim == len(vspatial)
	fc1b := net.t["value_fc1.bias"]
	hidDim, inDim := fc1w.dims[0], fc1w.dims[1]
	hid := s.hid[:hidDim]
	for o := range hid {
		v := dot(vspatial, fc1w.data[o*inDim:(o+1)*inDim], fc1b.data[o])
		hid[o] = max(v, 0)
	}
	fc2 := net.t["value_fc2.weight"]
	sum := dot(hid, fc2.data, net.t["value_fc2.bias"].data[0])
	value = float32(math.Tanh(float64(sum)))
	if net.wdlW != nil { // softmax over win/draw/loss logits
		var logit [3]float64
		top := math.Inf(-1)
		for k := range logit {
			logit[k] = float64(dot(hid, net.wdlW[k*hidDim:(k+1)*hidDim], net.wdlB[k]))
			top = max(top, logit[k])
		}
		var z float64
		for k := range logit {
			logit[k] = math.Exp(logit[k] - top)
			z += logit[k]
		}
		for k := range wdl {
			wdl[k] = float32(logit[k] / z)
		}
	}
	return policy, value, wdl
}
