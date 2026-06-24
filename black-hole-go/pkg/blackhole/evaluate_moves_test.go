package blackhole

import "testing"

// TestEvaluateMovesMatchesGetBestMove checks that the per-move scores from
// EvaluateMoves are consistent with GetBestMove: the best move GetBestMove
// returns must be one of the optimal moves in EvaluateMoves' result, and its
// reported score must match the game-theoretic value. We seed a few
// late-game positions (the regime where the hint feature actually runs).
func TestEvaluateMovesMatchesGetBestMove(t *testing.T) {
	prefixes := []int8{CellCount - 6, CellCount - 9, CellCount - 12}
	for _, prefix := range prefixes {
		ClearTT()
		board := NewMutableBoard()
		for i := int8(0); i < prefix; i++ {
			board.Play(i)
		}

		bestMove, bestScore := GetBestMove(board, false)
		scored := EvaluateMoves(board, false)

		if len(scored) == 0 {
			t.Fatalf("prefix %d: EvaluateMoves returned no moves", prefix)
		}

		// The side to move maximizes when NextMove > 0, else minimizes.
		maximizing := board.NextMove() > 0
		optimal := scored[0].Score
		var bestMoveScore int
		found := false
		for _, ms := range scored {
			if maximizing && ms.Score > optimal {
				optimal = ms.Score
			}
			if !maximizing && ms.Score < optimal {
				optimal = ms.Score
			}
			if ms.Move == bestMove {
				bestMoveScore = ms.Score
				found = true
			}
		}

		if !found {
			t.Fatalf("prefix %d: GetBestMove move %d missing from EvaluateMoves", prefix, bestMove)
		}
		if optimal != bestScore {
			t.Errorf("prefix %d: optimal EvaluateMoves score %d != GetBestMove score %d", prefix, optimal, bestScore)
		}
		if bestMoveScore != bestScore {
			t.Errorf("prefix %d: EvaluateMoves score %d for best move != GetBestMove score %d", prefix, bestMoveScore, bestScore)
		}
	}
}
