//go:build smallgame

package blackhole

import (
	"testing"
	"time"
)

type ttEffectResult struct {
	name     string
	move     int8
	score    int
	nodes    uint64
	duration time.Duration
}

func TestSmallgameTranspositionTableEffect(t *testing.T) {
	withTT := measureSmallgameSolve(t, "with TT", getBestMoveWithTTForTest)
	withoutTT := measureSmallgameSolve(t, "without TT", getBestMoveNoTT)

	if withTT.move != withoutTT.move || withTT.score != withoutTT.score {
		t.Fatalf(
			"TT changed result: with TT move=%d score=%d, without TT move=%d score=%d",
			withTT.move,
			withTT.score,
			withoutTT.move,
			withoutTT.score,
		)
	}

	nodeSpeedup := float64(withoutTT.nodes) / float64(withTT.nodes)
	timeSpeedup := float64(withoutTT.duration) / float64(withTT.duration)
	t.Logf("%s: move=%d score=%d nodes=%d time=%s", withTT.name, withTT.move, withTT.score, withTT.nodes, withTT.duration)
	t.Logf("%s: move=%d score=%d nodes=%d time=%s", withoutTT.name, withoutTT.move, withoutTT.score, withoutTT.nodes, withoutTT.duration)
	t.Logf("TT searched %.2fx fewer nodes and ran %.2fx faster", nodeSpeedup, timeSpeedup)
}

func measureSmallgameSolve(t *testing.T, name string, solve func(*MutableBoard, bool) (int8, int)) ttEffectResult {
	t.Helper()

	ClearTT()
	ResetStats()

	board := NewMutableBoard()
	for i := int8(0); i < int8(CellCount-13); i++ {
		board.Play(i)
	}

	start := time.Now()
	move, score := solve(board, false)
	duration := time.Since(start)
	board.flushNodes()

	nodes, _ := GetStats()
	return ttEffectResult{
		name:     name,
		move:     move,
		score:    score,
		nodes:    nodes,
		duration: duration,
	}
}

func getBestMoveWithTTForTest(b *MutableBoard, useWinLoss bool) (int8, int) {
	return GetBestMove(b, useWinLoss)
}

func getBestMoveNoTT(b *MutableBoard, useWinLoss bool) (int8, int) {
	defer b.flushNodes()

	alpha := -ImpossibleScore - 1
	beta := ImpossibleScore + 1
	maximizing := b.NextMove() > 0
	mask := b.Mask()

	bestMove := int8(-1)
	if maximizing {
		bestScore := -ImpossibleScore - 1
		for _, i := range staticMoveOrder {
			if mask&(uint32(1)<<uint(i)) == 0 {
				continue
			}
			b.Play(i)
			score := minimaxNoTT(b, alpha, beta, false, useWinLoss)
			b.Undo()

			if score > bestScore {
				bestScore = score
				bestMove = i
			}
			if bestScore > alpha {
				alpha = bestScore
			}
		}
		return bestMove, bestScore
	}

	bestScore := ImpossibleScore + 1
	for _, i := range staticMoveOrder {
		if mask&(uint32(1)<<uint(i)) == 0 {
			continue
		}
		b.Play(i)
		score := minimaxNoTT(b, alpha, beta, true, useWinLoss)
		b.Undo()

		if score < bestScore {
			bestScore = score
			bestMove = i
		}
		if bestScore < beta {
			beta = bestScore
		}
	}
	return bestMove, bestScore
}

func minimaxNoTT(b *MutableBoard, alpha, beta int, maximizing bool, useWinLoss bool) int {
	b.localNodes++
	b.localNodesAtDepth[b.filled]++
	if b.localNodes >= nodeFlushInterval {
		b.flushNodes()
	}

	if b.IsGameOver() {
		score := b.Score()
		if useWinLoss {
			if score > 0 {
				return 1
			} else if score < 0 {
				return -1
			}
			return 0
		}
		return score
	}

	mask := b.Mask()

	if maximizing {
		bestScore := -ImpossibleScore - 1
		for _, i := range staticMoveOrder {
			if mask&(uint32(1)<<uint(i)) == 0 {
				continue
			}
			b.Play(i)
			score := minimaxNoTT(b, alpha, beta, false, useWinLoss)
			b.Undo()

			if score > bestScore {
				bestScore = score
			}
			if bestScore > alpha {
				alpha = bestScore
			}
			if beta <= alpha {
				break
			}
		}
		return bestScore
	} else {
		bestScore := ImpossibleScore + 1
		for _, i := range staticMoveOrder {
			if mask&(uint32(1)<<uint(i)) == 0 {
				continue
			}
			b.Play(i)
			score := minimaxNoTT(b, alpha, beta, true, useWinLoss)
			b.Undo()

			if score < bestScore {
				bestScore = score
			}
			if bestScore < beta {
				beta = bestScore
			}
			if beta <= alpha {
				break
			}
		}
		return bestScore
	}
}
