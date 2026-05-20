package blackhole

import (
	"fmt"
	"math/bits"
)

type MutableBoard struct {
	cells     [21]int8
	openCount [21]int8
	history   [21]int8
	nextMove  int8
	filled    int8
	score     int16
	mask      uint32
	hashes    [6]uint64
}

var neighbors [21][6]int8
var neighborCounts [21]int8

func init() {
	rowColToIndex := func(row, col int) int8 {
		return int8(row*(row+1)/2 + col)
	}

	for row := 0; row < 6; row++ {
		for col := 0; col <= row; col++ {
			idx := rowColToIndex(row, col)
			count := 0
			if row-1 >= 0 {
				if col-1 >= 0 {
					neighbors[idx][count] = rowColToIndex(row-1, col-1)
					count++
				}
				if col <= row-1 {
					neighbors[idx][count] = rowColToIndex(row-1, col)
					count++
				}
			}
			if col-1 >= 0 {
				neighbors[idx][count] = rowColToIndex(row, col-1)
				count++
			}
			if col+1 <= row {
				neighbors[idx][count] = rowColToIndex(row, col+1)
				count++
			}
			if row+1 < 6 {
				neighbors[idx][count] = rowColToIndex(row+1, col)
				count++
				if col+1 <= row+1 {
					neighbors[idx][count] = rowColToIndex(row+1, col+1)
					count++
				}
			}
			neighborCounts[idx] = int8(count)
		}
	}
}

func NewMutableBoard() *MutableBoard {
	b := &MutableBoard{
		nextMove: 1,
		mask:     (1 << 21) - 1,
	}
	for i := 0; i < 21; i++ {
		b.openCount[i] = neighborCounts[i]
	}
	return b
}

func (b *MutableBoard) Play(idx int8) {
	valIdx := valToZobristIdx(b.nextMove)
	for s := 0; s < 6; s++ {
		b.hashes[s] ^= zobristTable[symMaps[s][idx]][valIdx]
	}

	b.history[b.filled] = idx
	b.cells[idx] = b.nextMove
	b.filled++
	b.mask &= ^(1 << idx)

	if b.openCount[idx] == 0 {
		b.score += int16(b.cells[idx])
	}

	for i := int8(0); i < neighborCounts[idx]; i++ {
		nIdx := neighbors[idx][i]
		b.openCount[nIdx]--
		if b.openCount[nIdx] == 0 {
			b.score += int16(b.cells[nIdx])
		}
	}

	if b.nextMove > 0 {
		b.nextMove = -b.nextMove
	} else {
		b.nextMove = -b.nextMove + 1
	}
}

func (b *MutableBoard) Undo() {
	b.filled--
	idx := b.history[b.filled]
	b.mask |= 1 << idx

	valIdx := valToZobristIdx(b.cells[idx])
	for s := 0; s < 6; s++ {
		b.hashes[s] ^= zobristTable[symMaps[s][idx]][valIdx]
	}

	if b.nextMove <= 0 {
		b.nextMove = -b.nextMove
	} else {
		b.nextMove = -(b.nextMove - 1)
	}

	for i := int8(0); i < neighborCounts[idx]; i++ {
		nIdx := neighbors[idx][i]
		if b.openCount[nIdx] == 0 {
			b.score -= int16(b.cells[nIdx])
		}
		b.openCount[nIdx]++
	}

	if b.openCount[idx] == 0 {
		b.score -= int16(b.cells[idx])
	}

	b.cells[idx] = 0
}

func (b *MutableBoard) IsGameOver() bool {
	return b.filled >= 20
}

func (b *MutableBoard) Score() int {
	return int(b.score)
}

func (b *MutableBoard) EmptyIndices() []int8 {
	indices := make([]int8, 0, 21-b.filled)
	m := b.mask
	for m != 0 {
		idx := bits.TrailingZeros32(m)
		indices = append(indices, int8(idx))
		m &= ^(1 << idx)
	}
	return indices
}

func (b *MutableBoard) At(row, col int) (int, error) {
	if row < 0 || row >= 6 || col < 0 || col > row {
		return 0, fmt.Errorf("out of bounds")
	}
	idx := row*(row+1)/2 + col
	return int(b.cells[idx]), nil
}

func (b *MutableBoard) AtIjk(coord BaryCoord) (int, error) {
	row := 5 - coord.i
	col := coord.k

	return b.At(row, col)
}

func (b *MutableBoard) NextMove() int8 {
	return b.nextMove
}

func (b *MutableBoard) Filled() int8 {
	return b.filled
}

func (b *MutableBoard) Mask() uint32 {
	return b.mask
}

func (b *MutableBoard) GetNeighbors(idx int) []int8 {
	var res []int8
	for i := int8(0); i < neighborCounts[idx]; i++ {
		res = append(res, neighbors[idx][i])
	}
	return res
}

func (b *MutableBoard) CanonicalHash() uint64 {
	minHash := b.hashes[0]
	for s := 1; s < 6; s++ {
		if b.hashes[s] < minHash {
			minHash = b.hashes[s]
		}
	}
	return minHash
}
