package blackhole

import (
	"encoding/json"
	"math"
	"os"
	"testing"
)

// boardFromCellsSlice reconstructs a board by replaying moves in play order,
// inferred from the signed piece magnitudes (P1 +k, P2 -k). Mirrors the WASM
// bridge's boardFromCells; used by the net/encoding tests.
func boardFromCellsSlice(t *testing.T, cells []int8) *MutableBoard {
	t.Helper()
	order := make([]int8, CellCount)
	for i := range order {
		order[i] = -1
	}
	filled := 0
	for idx, v := range cells {
		if v == 0 {
			continue
		}
		mag := int(v)
		if mag < 0 {
			mag = -mag
		}
		ply := 2 * (mag - 1)
		if v < 0 {
			ply++
		}
		if ply < 0 || ply >= CellCount || order[ply] != -1 {
			t.Fatalf("bad cells: %v", cells)
		}
		order[ply] = int8(idx)
		filled++
	}
	b := NewMutableBoard()
	for ply := 0; ply < filled; ply++ {
		if order[ply] == -1 {
			t.Fatalf("gap in move sequence: %v", cells)
		}
		b.Play(order[ply])
	}
	return b
}

type goldenPos struct {
	Cells    []int8    `json:"cells"`
	P1ToMove int       `json:"p1_to_move"`
	Policy   []float32 `json:"policy"`
	Value    float32   `json:"value"`
}

// TestAZNetGolden checks the Go forward pass matches the PyTorch model on the
// positions dumped by scripts/train_az_net.py, guaranteeing the two inference
// paths agree (encoding + conv/dense math).
func TestAZNetGolden(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	raw, err := os.ReadFile("testdata/aznet_golden.json")
	if err != nil {
		t.Skipf("no golden file (run scripts/train_az_net.py): %v", err)
	}
	var golden []goldenPos
	if err := json.Unmarshal(raw, &golden); err != nil {
		t.Fatalf("parse golden: %v", err)
	}
	net := DefaultNet()
	if net == nil {
		t.Fatal("DefaultNet() returned nil")
	}

	const tol = 2e-3
	for i, g := range golden {
		b := boardFromCellsSlice(t, g.Cells)
		wantP1 := b.NextMove() > 0
		if wantP1 != (g.P1ToMove == 1) {
			t.Fatalf("pos %d: reconstructed turn %v disagrees with golden p1_to_move=%d", i, wantP1, g.P1ToMove)
		}
		policy, value := net.Forward(b)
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
