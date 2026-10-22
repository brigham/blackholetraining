package blackhole

import (
	"fmt"
	"math/bits"
	"sort"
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

	// Node counters are accumulated locally (a board is owned by a single
	// goroutine during a search) and flushed to the global atomic counters in
	// bulk. This avoids per-node atomic increments on shared cache lines, which
	// otherwise dominate runtime under parallel search (all workers hammer the
	// same NodesAtDepth slots). See flushNodes / nodeFlushInterval in minmax.go.
	localNodes        uint64
	localNodesAtDepth [CellCount + 1]uint64

	// TT counters are accumulated locally for the same reason as the node
	// counters above and flushed in the same bulk pass, indexed by depth
	// (b.filled at the probing/storing node). Probes counts probe attempts (TT
	// reads after the game-over check), Hits counts probes whose slot held our
	// position's hash, Cutoffs counts probes that produced an early return, and
	// Stores counts TT writes. Array-of-structs (rather than four separate
	// arrays) keeps a depth's four counters on one cache line, so a node touches
	// a single line for all its TT increments.
	localTTAtDepth [CellCount + 1]ttDepthCounters
}

// ttDepthCounters holds the transposition-table event counts for a single ply.
// The fields are uint64 and 8-byte aligned, so their addresses are valid atomic
// targets when flushed into the global per-depth table.
type ttDepthCounters struct {
	Probes  uint64
	Hits    uint64
	Cutoffs uint64
	Stores  uint64
}

var neighbors [CellCount][MaxNeighbors]int8
var neighborCounts [CellCount]int8
var nbMask [CellCount]uint32

// staticMoveOrder lists every cell index ordered by descending neighbor count.
// Move ordering in the search depends only on neighborCounts, which never
// changes, so we compute this ordering once and reuse it on every node instead
// of allocating and sorting a slice per call.
var staticMoveOrder [CellCount]int8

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
			for i := 0; i < count; i++ {
				nbMask[idx] |= 1 << uint(neighbors[idx][i])
			}
		}
	}

	for i := range staticMoveOrder {
		staticMoveOrder[i] = int8(i)
	}
	// Order by descending neighbor count, breaking ties by ascending cell index.
	// The ascending-index tie order matters: it preserves the board's spatial
	// locality and measurably improves alpha-beta pruning over an arbitrary tie
	// order. Use a total comparator so the result is independent of sort stability.
	sort.Slice(staticMoveOrder[:], func(a, b int) bool {
		ca, cb := neighborCounts[staticMoveOrder[a]], neighborCounts[staticMoveOrder[b]]
		if ca != cb {
			return ca > cb
		}
		return staticMoveOrder[a] < staticMoveOrder[b]
	})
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
					// Swap specific value for safe sentinel (precombined XOR)
					b.hashes[s] ^= safeSwapTable[symMaps[s][nIdx]][nValIdx]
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
					// Swap safe sentinel back to specific value (precombined XOR)
					b.hashes[s] ^= safeSwapTable[symMaps[s][nIdx]][nValIdx]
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

func (b *MutableBoard) Cells() [CellCount]int8 {
	return b.cells
}

func (b *MutableBoard) GetNeighbors(idx int) []int8 {
	var res []int8
	for i := int8(0); i < neighborCounts[idx]; i++ {
		res = append(res, neighbors[idx][i])
	}
	return res
}

// Hash returns the orientation-0 Zobrist hash of the current board state.
func (b *MutableBoard) Hash() uint64 {
	return b.hashes[0]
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
