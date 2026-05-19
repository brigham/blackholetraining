package blackhole

import "math/bits"

const ImpossibleScore = 100

var Nodes uint64

func Minimax(b *MutableBoard, alpha, beta int, maximizing bool, useWinLoss bool) int {
	Nodes++
	if b.IsGameOver() {
		score := b.Score()
		if useWinLoss {
			if score > 0 {
				return 1
			} else if score < 0 {
				return -1
			} else {
				return 0
			}
		}
		return score
	}

	mask := b.Mask()
	if maximizing {
		bestScore := -ImpossibleScore - 1
		for mask != 0 {
			i := int8(bits.TrailingZeros32(mask))
			mask &= ^(1 << i)

			b.Play(i)
			score := Minimax(b, alpha, beta, false, useWinLoss)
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
		for mask != 0 {
			i := int8(bits.TrailingZeros32(mask))
			mask &= ^(1 << i)

			b.Play(i)
			score := Minimax(b, alpha, beta, true, useWinLoss)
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

func GetBestMove(b *MutableBoard, useWinLoss bool) (int8, int) {
	alpha := -ImpossibleScore - 1
	beta := ImpossibleScore + 1
	maximizing := b.NextMove() > 0

	bestMove := int8(-1)
	mask := b.Mask()
	if maximizing {
		bestScore := -ImpossibleScore - 1
		for mask != 0 {
			i := int8(bits.TrailingZeros32(mask))
			mask &= ^(1 << i)

			b.Play(i)
			score := Minimax(b, alpha, beta, false, useWinLoss)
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
	} else {
		bestScore := ImpossibleScore + 1
		for mask != 0 {
			i := int8(bits.TrailingZeros32(mask))
			mask &= ^(1 << i)

			b.Play(i)
			score := Minimax(b, alpha, beta, true, useWinLoss)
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
}
