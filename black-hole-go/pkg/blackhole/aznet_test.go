package blackhole

import (
	"encoding/json"
	"math"
	"os"
	"testing"
)

// boardFromCellsSlice wraps BoardFromCells for tests.
func boardFromCellsSlice(t *testing.T, cells []int8) *MutableBoard {
	t.Helper()
	b, err := BoardFromCells(cells)
	if err != nil {
		t.Fatalf("bad cells %v: %v", cells, err)
	}
	return b
}

type goldenPos struct {
	Cells    []int8    `json:"cells"`
	P1ToMove int       `json:"p1_to_move"`
	Policy   []float32 `json:"policy"`
	Value    float32   `json:"value"`
	WDL      []float32 `json:"wdl"` // win/draw/loss probabilities, if the net has the head
}

// TestAZNetGolden checks the Go forward pass matches the PyTorch model on the
// positions dumped by scripts/train_az_net.py, guaranteeing the two inference
// paths agree (encoding + conv/dense math).
func TestAZNetGolden(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	net := DefaultNet()
	if net == nil {
		t.Fatal("DefaultNet() returned nil")
	}
	checkGolden(t, net, "testdata/aznet_golden.json")
}

// TestAZResNetGolden checks the residual-tower forward pass against PyTorch on
// a tiny fully randomized AZResNet (scripts/make_resnet_golden.py).
func TestAZResNetGolden(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	net, err := LoadNetFile("testdata/aznet_res_golden.bhn")
	if err != nil {
		t.Fatal(err)
	}
	if !net.residual || len(net.convs) != 5 {
		t.Fatalf("parsed residual=%v convs=%d, want residual with stem + 2 blocks", net.residual, len(net.convs))
	}
	checkGolden(t, net, "testdata/aznet_res_golden.json")
}

// TestAZNetV1Golden checks the v1 (mover-relative) encoding end to end: a
// tiny randomized plain net taking 24 planes (scripts/make_resnet_golden.py).
func TestAZNetV1Golden(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	net, err := LoadNetFile("testdata/aznet_v1_golden.bhn")
	if err != nil {
		t.Fatal(err)
	}
	if net.planes != ObsPlanesV1 {
		t.Fatalf("parsed planes=%d, want %d", net.planes, ObsPlanesV1)
	}
	checkGolden(t, net, "testdata/aznet_v1_golden.json")
}

// TestAZNetV2Golden checks the v2 (safe-piece) encoding end to end: a
// tiny randomized plain net taking 28 planes (scripts/make_resnet_golden.py).
func TestAZNetV2Golden(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	net, err := LoadNetFile("testdata/aznet_v2_golden.bhn")
	if err != nil {
		t.Fatal(err)
	}
	if net.planes != ObsPlanesV2 {
		t.Fatalf("parsed planes=%d, want %d", net.planes, ObsPlanesV2)
	}
	checkGolden(t, net, "testdata/aznet_v2_golden.json")
}

func checkGolden(t *testing.T, net *AZNet, path string) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("no golden file %s: %v", path, err)
	}
	var golden []goldenPos
	if err := json.Unmarshal(raw, &golden); err != nil {
		t.Fatalf("parse golden: %v", err)
	}

	const tol = 2e-3
	for i, g := range golden {
		b := boardFromCellsSlice(t, g.Cells)
		wantP1 := b.NextMove() > 0
		if wantP1 != (g.P1ToMove == 1) {
			t.Fatalf("pos %d: reconstructed turn %v disagrees with golden p1_to_move=%d", i, wantP1, g.P1ToMove)
		}
		policy, value, wdl := net.ForwardWDL(b)
		if net.HasWDL() != (g.WDL != nil) {
			t.Fatalf("pos %d: HasWDL=%v but golden wdl=%v", i, net.HasWDL(), g.WDL)
		}
		for k, want := range g.WDL {
			if math.Abs(float64(wdl[k]-want)) > tol {
				t.Errorf("pos %d: wdl[%d] got %.6f want %.6f", i, k, wdl[k], want)
			}
		}
		if math.Abs(float64(value-g.Value)) > tol {
			t.Errorf("pos %d: value got %.6f want %.6f", i, value, g.Value)
		}
		for c := 0; c < CellCount; c++ {
			if math.Abs(float64(policy[c]-g.Policy[c])) > tol {
				t.Errorf("pos %d cell %d: policy got %.6f want %.6f", i, c, policy[c], g.Policy[c])
			}
		}
	}
}

// benchBoard returns a mid-opening position (6 pieces placed) for benchmarks.
func benchBoard() *MutableBoard {
	b := NewMutableBoard()
	for _, mv := range []int8{0, 20, 10, 15, 5, 3} {
		b.Play(mv)
	}
	return b
}

func BenchmarkAZNetForward(b *testing.B) {
	net := DefaultNet()
	if net == nil {
		b.Skip("net is 6-row only")
	}
	board := benchBoard()
	b.ReportAllocs()
	for b.Loop() {
		net.Forward(board)
	}
}

// BenchmarkMCTSNetPure times one rules-only (K=1) net-guided search, the unit
// of work in tabula-rasa self-play.
func BenchmarkMCTSNetPure(b *testing.B) {
	net := DefaultNet()
	if net == nil {
		b.Skip("net is 6-row only")
	}
	board := benchBoard()
	b.ReportAllocs()
	for b.Loop() {
		MCTSSearch(board, MCTSConfig{Simulations: 200, K: 1, Exploration: 1.6, Net: net})
	}
}

// BenchmarkAZNetForwardFile times the forward pass of the net in
// $AZNET_BENCH_WEIGHTS (e.g. a candidate AZResNet size).
func BenchmarkAZNetForwardFile(b *testing.B) {
	path := os.Getenv("AZNET_BENCH_WEIGHTS")
	if path == "" {
		b.Skip("set AZNET_BENCH_WEIGHTS to a .bhn file")
	}
	net, err := LoadNetFile(path)
	if err != nil {
		b.Fatal(err)
	}
	board := benchBoard()
	b.ReportAllocs()
	for b.Loop() {
		net.Forward(board)
	}
}
