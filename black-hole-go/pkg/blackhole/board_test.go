package blackhole

import (
	"testing"
)

func TestBaryCoordInvariant(t *testing.T) {
	for i := 0; i < 21; i++ {
		b := indexToBary[i]
		sum := b.i + b.j + b.k
		if sum != 5 {
			t.Errorf("Index %d: BaryCoord %+v sum is %d, expected 5", i, b, sum)
		}
	}
}

func TestSymmetryConsistency(t *testing.T) {
	// Test that rotating 120 degrees 3 times returns to identity
	for i := 0; i < 21; i++ {
		idx := int8(i)
		r1 := symMaps[1][idx]
		r2 := symMaps[1][r1]
		r3 := symMaps[1][r2]
		if r3 != idx {
			t.Errorf("Index %d: Rotating 120 deg 3 times resulted in index %d", i, r3)
		}
	}

	// Test that Flip JK is its own inverse
	for i := 0; i < 21; i++ {
		idx := int8(i)
		f1 := symMaps[3][idx]
		f2 := symMaps[3][f1]
		if f2 != idx {
			t.Errorf("Index %d: Flipping twice resulted in index %d", i, f2)
		}
	}
}

func TestIncrementalHashing(t *testing.T) {
	b := NewMutableBoard()
	
	// Helper to calculate hash from scratch
	fullHash := func(board *MutableBoard) uint64 {
		h := zobristScoreTable[scoreToZobristIdx(int(board.score))]
		for i := 0; i < 21; i++ {
			val := board.cells[i]
			if val != 0 {
				h ^= zobristTable[i][valToZobristIdx(val)]
			}
		}
		return h
	}

	// Play several moves and check hash consistency
	moves := []int8{0, 5, 10, 2, 19, 15}
	for _, m := range moves {
		b.Play(m)
		if b.hashes[0] != fullHash(b) {
			t.Errorf("Hash mismatch after playing %d: inc=%x, full=%x", m, b.hashes[0], fullHash(b))
		}
	}

	// Undo and check consistency
	for i := len(moves) - 1; i >= 0; i-- {
		b.Undo()
		if b.hashes[0] != fullHash(b) {
			t.Errorf("Hash mismatch after undoing %d: inc=%x, full=%x", moves[i], b.hashes[0], fullHash(b))
		}
	}
}

func TestSymmetricBoardHashing(t *testing.T) {
	// Board 1: piece 1 at index 0 (Top Corner)
	b1 := NewMutableBoard()
	b1.Play(0)

	// Board 2: piece 1 at index 15 (Bottom Left Corner)
	b2 := NewMutableBoard()
	b2.Play(15)

	// Board 3: piece 1 at index 20 (Bottom Right Corner)
	b3 := NewMutableBoard()
	b3.Play(20)

	h1 := b1.CanonicalHash()
	h2 := b2.CanonicalHash()
	h3 := b3.CanonicalHash()

	if h1 != h2 || h1 != h3 {
		t.Errorf("Symmetric corners have different canonical hashes: h1=%x, h2=%x, h3=%x", h1, h2, h3)
	}
}

func TestScoringLogic(t *testing.T) {
	b := NewMutableBoard()
	
	// Play 20 moves, leaving index 20 (Bottom Right Corner) empty.
	// Index 20's neighbors are 14 and 19.
	// We'll play values 10 at index 14 and -5 at index 19.
	// Expected score: -(10 + -5) = -5.
	
	for i := int8(0); i < 20; i++ {
		// Just play moves sequentially to fill the board except index 20
		// Note: Play(i) uses b.nextMove which cycles 1, -1, 2, -2...
		b.Play(i)
	}

	// Identify neighbors of 20
	ns := b.GetNeighbors(20)
	
	// Check if b.Score() correctly identifies the adjacent sum
	adjSum := 0
	for _, nIdx := range ns {
		adjSum += int(b.cells[nIdx])
	}
	
	expectedScore := -adjSum
	if b.Score() != expectedScore {
		t.Errorf("Score mismatch: got %d, expected %d (adjSum was %d)", b.Score(), expectedScore, adjSum)
	}
}
