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

var indexToBary [21]BaryCoord
var baryToIndex map[BaryCoord]int8

// Symmetry maps: [SymmetryIndex][BoardIndex] -> Symmetrically Equivalent BoardIndex
var symMaps [6][21]int8

// Zobrist Tables
// 21 positions, 21 values (0..19 are pieces -10..10, index 20 is the SAFE_SENTINEL)
var zobristTable [21][21]uint64
// 201 possible scores (-100 to 100)
var zobristScoreTable [201]uint64

const SAFE_SENTINEL_IDX = 20

func init() {
	baryToIndex = make(map[BaryCoord]int8)
	idx := 0
	for row := 0; row < 6; row++ {
		for col := 0; col <= row; col++ {
			i := 5 - row
			k := col
			j := row - col
			coord := BaryCoord{i: i, j: j, k: k}
			indexToBary[idx] = coord
			baryToIndex[coord] = int8(idx)
			idx++
		}
	}

	for i := 0; i < 21; i++ {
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
	for i := 0; i < 21; i++ {
		for j := 0; j < 21; j++ {
			zobristTable[i][j] = r.Uint64()
		}
	}
	for i := 0; i < 201; i++ {
		zobristScoreTable[i] = r.Uint64()
	}
}

func valToZobristIdx(val int8) int {
	if val < 0 {
		return int(val + 10)
	}
	return int(val + 9)
}

func scoreToZobristIdx(score int) int {
	return score + 100
}
