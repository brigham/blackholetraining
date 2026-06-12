package blackhole

import (
	"fmt"
	"math/bits"
)

type MutableBoard struct {
	cells     [CellCount]int8
	openCount [CellCount]int8
	history   [CellCount]int8
	nextMove  int8
	filled    int8
	score     int16
	mask      uint32
	hashes    [SymmetryCount]uint64
}

var neighbors [CellCount][MaxNeighbors]int8
var neighborCounts [CellCount]int8

func init() {
	rowColToIndex := func(row, col int) int8 {
		return int8(row*(row+1)/2 + col)
	}

	for row := 0; row < BoardRows; row++ {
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
			if row+1 < BoardRows {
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
		mask:     (1 << CellCount) - 1,
	}
	for i := 0; i < CellCount; i++ {
		b.openCount[i] = neighborCounts[i]
	}
	// Initial score hash (score is 0)
	hScore := zobristScoreTable[scoreToZobristIdx(0)]
	for s := 0; s < SymmetryCount; s++ {
		b.hashes[s] = hScore
	}
	return b
}

func (b *MutableBoard) Play(idx int8) {
	// 1. XOR out old score
	hScoreOld := zobristScoreTable[scoreToZobristIdx(int(b.score))]
	for s := 0; s < SymmetryCount; s++ {
		b.hashes[s] ^= hScoreOld
	}

	b.history[b.filled] = idx
	b.cells[idx] = b.nextMove
	b.filled++
	b.mask &= ^(1 << idx)

	// 2. Handle new piece safety
	valIdx := valToZobristIdx(b.nextMove)
	if b.openCount[idx] == 0 {
		// Piece is safe immediately
		b.score += int16(b.cells[idx])
		for s := 0; s < SymmetryCount; s++ {
			b.hashes[s] ^= zobristTable[symMaps[s][idx]][SAFE_SENTINEL_IDX]
		}
	} else {
		// Piece is still open
		for s := 0; s < SymmetryCount; s++ {
			b.hashes[s] ^= zobristTable[symMaps[s][idx]][valIdx]
		}
	}

	// 3. Update neighbors and their safety
	for i := int8(0); i < neighborCounts[idx]; i++ {
		nIdx := neighbors[idx][i]
		b.openCount[nIdx]--

		if b.openCount[nIdx] == 0 {
			// Neighbor just became safe!
			nVal := b.cells[nIdx]
			if nVal != 0 {
				b.score += int16(nVal)
				nValIdx := valToZobristIdx(nVal)
				for s := 0; s < SymmetryCount; s++ {
					// Swap specific value for safe sentinel
					b.hashes[s] ^= zobristTable[symMaps[s][nIdx]][nValIdx]
					b.hashes[s] ^= zobristTable[symMaps[s][nIdx]][SAFE_SENTINEL_IDX]
				}
			}
		}
	}

	// 4. Update next move
	if b.nextMove > 0 {
		b.nextMove = -b.nextMove
	} else {
		b.nextMove = -b.nextMove + 1
	}

	// 5. XOR in new score
	hScoreNew := zobristScoreTable[scoreToZobristIdx(int(b.score))]
	for s := 0; s < SymmetryCount; s++ {
		b.hashes[s] ^= hScoreNew
	}
}

func (b *MutableBoard) Undo() {
	// 1. XOR out old score
	hScoreOld := zobristScoreTable[scoreToZobristIdx(int(b.score))]
	for s := 0; s < SymmetryCount; s++ {
		b.hashes[s] ^= hScoreOld
	}

	b.filled--
	idx := b.history[b.filled]
	b.mask |= 1 << idx

	// 2. Revert next move
	if b.nextMove <= 0 {
		b.nextMove = -b.nextMove
	} else {
		b.nextMove = -(b.nextMove - 1)
	}

	// 3. Revert neighbor safety
	for i := int8(0); i < neighborCounts[idx]; i++ {
		nIdx := neighbors[idx][i]
		if b.openCount[nIdx] == 0 {
			// Neighbor was safe, now becoming open
			nVal := b.cells[nIdx]
			if nVal != 0 {
				b.score -= int16(nVal)
				nValIdx := valToZobristIdx(nVal)
				for s := 0; s < SymmetryCount; s++ {
					// Swap safe sentinel back to specific value
					b.hashes[s] ^= zobristTable[symMaps[s][nIdx]][SAFE_SENTINEL_IDX]
					b.hashes[s] ^= zobristTable[symMaps[s][nIdx]][nValIdx]
				}
			}
		}
		b.openCount[nIdx]++
	}

	// 4. Handle piece removal
	valIdx := valToZobristIdx(b.cells[idx])
	if b.openCount[idx] == 0 {
		// Piece was safe
		b.score -= int16(b.cells[idx])
		for s := 0; s < SymmetryCount; s++ {
			b.hashes[s] ^= zobristTable[symMaps[s][idx]][SAFE_SENTINEL_IDX]
		}
	} else {
		// Piece was open
		for s := 0; s < SymmetryCount; s++ {
			b.hashes[s] ^= zobristTable[symMaps[s][idx]][valIdx]
		}
	}

	b.cells[idx] = 0

	// 5. XOR in new score
	hScoreNew := zobristScoreTable[scoreToZobristIdx(int(b.score))]
	for s := 0; s < SymmetryCount; s++ {
		b.hashes[s] ^= hScoreNew
	}
}

func (b *MutableBoard) IsGameOver() bool {
	return b.filled >= GameOverPly
}

func (b *MutableBoard) Score() int {
	return int(b.score)
}

func (b *MutableBoard) EmptyIndices() []int8 {
	indices := make([]int8, 0, CellCount-int(b.filled))
	m := b.mask
	for m != 0 {
		idx := bits.TrailingZeros32(m)
		indices = append(indices, int8(idx))
		m &= ^(1 << idx)
	}
	return indices
}

func (b *MutableBoard) At(row, col int) (int, error) {
	if row < 0 || row >= BoardRows || col < 0 || col > row {
		return 0, fmt.Errorf("out of bounds")
	}
	idx := row*(row+1)/2 + col
	return int(b.cells[idx]), nil
}

func (b *MutableBoard) AtIjk(coord BaryCoord) (int, error) {
	row := BoardRows - 1 - coord.i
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
	for s := 1; s < SymmetryCount; s++ {
		if b.hashes[s] < minHash {
			minHash = b.hashes[s]
		}
	}
	return minHash
}

func (b *MutableBoard) Clone() *MutableBoard {
	newB := *b
	return &newB
}
