package blackhole

import (
	"math/rand"
)

type BaryCoord struct {
	i int
	j int
	k int
}

func (coord BaryCoord) flipJK() BaryCoord {
	return BaryCoord{coord.i, coord.k, coord.j}
}

func (coord BaryCoord) rotate120() BaryCoord {
	return BaryCoord{coord.k, coord.i, coord.j}
}

func (coord BaryCoord) rotate240() BaryCoord {
	return BaryCoord{coord.j, coord.k, coord.i}
}

var indexToBary [CellCount]BaryCoord
var baryToIndex map[BaryCoord]int8

// Symmetry maps: [SymmetryIndex][BoardIndex] -> Symmetrically Equivalent BoardIndex
var symMaps [SymmetryCount][CellCount]int8

// Zobrist Tables
// ZobristValueCount stores piece values plus the SAFE_SENTINEL.
var zobristTable [CellCount][ZobristValueCount]uint64

// 201 possible scores (-100 to 100)
var zobristScoreTable [ScoreTableSize]uint64

func init() {
	baryToIndex = make(map[BaryCoord]int8)
	idx := 0
	for row := 0; row < BoardRows; row++ {
		for col := 0; col <= row; col++ {
			i := BoardRows - 1 - row
			k := col
			j := row - col
			coord := BaryCoord{i: i, j: j, k: k}
			indexToBary[idx] = coord
			baryToIndex[coord] = int8(idx)
			idx++
		}
	}

	for i := 0; i < CellCount; i++ {
		b := indexToBary[i]
		symMaps[0][i] = int8(i)
		symMaps[1][i] = baryToIndex[b.rotate120()]
		symMaps[2][i] = baryToIndex[b.rotate240()]
		f := b.flipJK()
		symMaps[3][i] = baryToIndex[f]
		symMaps[4][i] = baryToIndex[f.rotate120()]
		symMaps[5][i] = baryToIndex[f.rotate240()]
	}

	r := rand.New(rand.NewSource(42))
	for i := 0; i < CellCount; i++ {
		for j := 0; j < ZobristValueCount; j++ {
			zobristTable[i][j] = r.Uint64()
		}
	}
	for i := 0; i < ScoreTableSize; i++ {
		zobristScoreTable[i] = r.Uint64()
	}
}

func valToZobristIdx(val int8) int {
	if val < 0 {
		return int(val + MaxPieceValue)
	}
	return int(val + MaxPieceValue - 1)
}

func scoreToZobristIdx(score int) int {
	return score + ScoreLimit
}
