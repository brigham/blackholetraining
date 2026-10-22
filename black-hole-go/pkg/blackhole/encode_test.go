package blackhole

import (
	"math"
	"testing"
)

func TestEncodeObsV2Properties(t *testing.T) {
	b := NewMutableBoard()
	// Initial empty board, P1 to move (nextMove = 1).
	out := make([]float32, ObsSizeV2)
	EncodeObsV2(b, out)

	plane := func(p, row, col int) float32 {
		return out[p*BoardRows*BoardRows+row*BoardRows+col]
	}

	// Turn 0: empty board.
	// All in-board cells should have valid=1 (plane 21) and empty=1 (plane 20).
	// Seat=1 (plane 22), nextPiece=0.1 (plane 23), moverBankedScore=0 (plane 27).
	for i := 0; i < CellCount; i++ {
		r, c := rowColOfCell(i)
		if plane(21, r, c) != 1 {
			t.Errorf("cell %d: valid != 1", i)
		}
		if plane(20, r, c) != 1 {
			t.Errorf("cell %d: empty != 1", i)
		}
		if plane(24, r, c) != 0 || plane(25, r, c) != 0 {
			t.Errorf("cell %d: safe pieces on empty board", i)
		}
		if plane(26, r, c) != 0 {
			t.Errorf("cell %d: signed open value on empty board", i)
		}
	}
	if plane(22, 0, 0) != 1.0 {
		t.Errorf("seat plane != 1")
	}
	if math.Abs(float64(plane(23, 0, 0)-0.1)) > 1e-6 {
		t.Errorf("next piece plane != 0.1, got %f", plane(23, 0, 0))
	}
	if plane(27, 0, 0) != 0.0 {
		t.Errorf("banked score plane != 0.0, got %f", plane(27, 0, 0))
	}

	// Play corner 0 with piece 1 (P1). Corner 0 has 2 neighbors: cells 1 and 2.
	b.Play(0) // P1 plays 1 at cell 0
	EncodeObsV2(b, out)
	// Now P2 to move (sign = -1, next = 1).
	r0, c0 := rowColOfCell(0)
	// From P2's perspective: piece at cell 0 is opponent's piece 1 (-1).
	// It has 2 empty neighbors (cells 1 and 2), so it is OPEN.
	// Opponent piece 1 is in plane 10.
	if plane(10, r0, c0) != 1.0 {
		t.Errorf("plane 10 at cell 0 should be 1.0, got %f", plane(10, r0, c0))
	}
	// Signed open value at cell 0 should be -0.1 (opponent's 1 from mover P2's view).
	if math.Abs(float64(plane(26, r0, c0)-(-0.1))) > 1e-6 {
		t.Errorf("plane 26 at cell 0 should be -0.1, got %f", plane(26, r0, c0))
	}
	if plane(24, r0, c0) != 0.0 || plane(25, r0, c0) != 0.0 {
		t.Errorf("cell 0 should not be safe yet")
	}

	// P2 plays cell 1 with -1.
	b.Play(1)
	// P1 to move. Play cell 2 with 2.
	b.Play(2)
	// Now cell 0 has neighbors 1 and 2, BOTH occupied!
	// Corner 0 has only 2 neighbors, so openCount[0] == 0! Cell 0 is now SAFE!
	if b.openCount[0] != 0 {
		t.Fatalf("expected corner 0 to have openCount 0, got %d", b.openCount[0])
	}
	if b.score != 1 {
		t.Fatalf("expected b.score == 1 (P1's 1 is safe), got %d", b.score)
	}

	// Now P2 to move.
	EncodeObsV2(b, out)
	// Cell 0 is safe opponent piece 1 from P2's view.
	// Safe piece should be in opponent safe plane (plane 25), NOT in plane 10, and NOT in plane 26!
	if plane(25, r0, c0) != 1.0 {
		t.Errorf("plane 25 (opponent safe) at cell 0 should be 1.0, got %f", plane(25, r0, c0))
	}
	if plane(10, r0, c0) != 0.0 {
		t.Errorf("plane 10 (open piece) at cell 0 should be 0.0 for safe piece, got %f", plane(10, r0, c0))
	}
	if plane(26, r0, c0) != 0.0 {
		t.Errorf("plane 26 (signed open val) at cell 0 should be 0.0 for safe piece, got %f", plane(26, r0, c0))
	}
	// P2's mover banked score should be -1/55.0 (P1 is ahead by 1, so P2 is behind by 1).
	wantBanked := float32(-1.0 / 55.0)
	if math.Abs(float64(plane(27, 0, 0)-wantBanked)) > 1e-6 {
		t.Errorf("plane 27 banked score: want %f, got %f", wantBanked, plane(27, 0, 0))
	}
}
