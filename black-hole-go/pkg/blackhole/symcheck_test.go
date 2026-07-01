package blackhole

import (
	"math/bits"
	"math/rand"
	"testing"
)

// pySym mirrors black_hole/az_net.py:SYM (dumped) — SYM[s][i] is the new position
// of old cell i under symmetry s. This test proves those permutations are true
// game automorphisms (the exact solver value is invariant), so training-time
// symmetry augmentation is teaching the net a REAL invariance, not a false one.
var pySym = [6][21]int{
	{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20},
	{0, 2, 1, 5, 4, 3, 9, 8, 7, 6, 14, 13, 12, 11, 10, 20, 19, 18, 17, 16, 15},
	{15, 10, 16, 6, 11, 17, 3, 7, 12, 18, 1, 4, 8, 13, 19, 0, 2, 5, 9, 14, 20},
	{20, 14, 19, 9, 13, 18, 5, 8, 12, 17, 2, 4, 7, 11, 16, 0, 1, 3, 6, 10, 15},
	{15, 16, 10, 17, 11, 6, 18, 12, 7, 3, 19, 13, 8, 4, 1, 20, 14, 9, 5, 2, 0},
	{20, 19, 14, 18, 13, 9, 17, 12, 8, 5, 16, 11, 7, 4, 2, 15, 10, 6, 3, 1, 0},
}

func TestSymmetryPermsAreGameAutomorphisms(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("6-row only")
	}
	rng := rand.New(rand.NewSource(99))
	for trial := 0; trial < 40; trial++ {
		// Random position with few enough empties that solving is cheap.
		b := NewMutableBoard()
		for bits.OnesCount32(b.Mask()) > 12 && !b.IsGameOver() {
			e := b.EmptyIndices()
			b.Play(e[rng.Intn(len(e))])
		}
		_, want := GetBestMove(b, false)
		cells := b.Cells()

		for s := 1; s < 6; s++ {
			var permCells []int8 = make([]int8, CellCount)
			for i := 0; i < CellCount; i++ {
				permCells[pySym[s][i]] = cells[i]
			}
			pb := boardFromCellsSlice(t, permCells)
			_, got := GetBestMove(pb, false)
			if got != want {
				t.Fatalf("trial %d sym %d: solver value changed %d -> %d (perm is NOT a game symmetry)",
					trial, s, want, got)
			}
		}
	}
}
