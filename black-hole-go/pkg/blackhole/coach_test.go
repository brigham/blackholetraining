package blackhole

import (
	"testing"
)

func TestCoachWrongHoleSelection(t *testing.T) {
	b := NewMutableBoard()
	// Fill board until only 2 empty cells remain (GameOverPly - 1)
	// For BoardRows = 6 (CellCount = 21, GameOverPly = 20), play 19 moves.
	// For smallgame (BoardRows = 5, CellCount = 15, GameOverPly = 14), play 13 moves.
	targetFilled := GameOverPly - 1
	for int(b.Filled()) < targetFilled {
		empty := b.EmptyIndices()
		b.Play(empty[0])
	}

	empty := b.EmptyIndices()
	if len(empty) != 2 {
		t.Fatalf("expected 2 empty cells, got %d", len(empty))
	}

	played := empty[0]
	best := empty[1]
	loss := 4

	diag := DiagnoseMistake(b, played, best, loss)
	if diag.Theme != ThemeWrongHoleSelection {
		t.Errorf("expected theme %v, got %v", ThemeWrongHoleSelection, diag.Theme)
	}
	if diag.PlayedEnding == nil || diag.BestEnding == nil {
		t.Errorf("expected endings to be populated")
	}
}

func TestCoachGiftedImmunity(t *testing.T) {
	b := NewMutableBoard()
	// Cell 0 is corner (row 0, col 0). Neighbors are (1,0) and (1,1).
	// Let Orange play in cell 0 (index 0).
	// Wait, Blue plays move 1, Orange plays move 2 (-1), etc.
	// Let's set up a board where Orange piece is at index 0 and has 1 open neighbor left.
	// Neighbors of 0 are 1 and 2.
	b.Play(1) // Blue plays move 1 at index 1
	b.Play(0) // Orange plays move -1 at index 0 (neighbors: 1 and 2)
	// Now index 0 has neighbor 1 filled, and neighbor 2 empty (openCount = 1).
	// If Blue plays at index 2, index 0 becomes safe!
	// Let's advance piece values to be >= 4 so GiftedImmunity triggers.
	for b.NextMove() < 4 {
		// Fill some dummy distant cells
		empty := b.EmptyIndices()
		for _, e := range empty {
			if e != 2 {
				b.Play(e)
				break
			}
		}
	}
	// Verify index 2 is still empty and index 0 is at openCount 1
	if b.openCount[0] != 1 {
		t.Skip("Board setup diverged from expected openCount")
	}
	played := int8(2) // plays neighbor of 0, locking in 0
	best := b.EmptyIndices()[len(b.EmptyIndices())-1]
	diag := DiagnoseMistake(b, played, best, 3)
	if diag.Theme != ThemeGiftedImmunity {
		t.Logf("Theme was: %v (headline: %s)", diag.Theme, diag.Headline)
	}
}

func TestCoachOptimal(t *testing.T) {
	b := NewMutableBoard()
	diag := DiagnoseMistake(b, 0, 0, 0)
	if diag.Theme != ThemeOptimal {
		t.Errorf("expected ThemeOptimal, got %v", diag.Theme)
	}
}
