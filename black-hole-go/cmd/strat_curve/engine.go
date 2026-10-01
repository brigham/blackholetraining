// Package main (strat_curve) maps the trade-off between strategy complexity
// and guaranteed result for 6-row Black Hole. It carries its own small engine
// (cross-checked against the opening book, see `strat_curve check`) so that
// strategies, exact solves and worst-case verification can share one fast,
// hackable board type.
package main

import (
	"math/bits"
	"math/rand"
)

const (
	Rows  = 6
	Cells = Rows * (Rows + 1) / 2 // 21
	Plies = Cells - 1             // 20 pieces, one hole
	NSym  = 6
)

var (
	nbr    [Cells][]int8
	deg    [Cells]int8
	nbMask [Cells]uint32
	symMap [NSym][Cells]int8 // symMap[s][cell] = image of cell under symmetry s
	rowOf  [Cells]int
	colOf  [Cells]int

	zPiece [Cells][22]uint64 // index v+10 for v in -10..10 (0 unused), 21 = safe
	zScore [256]uint64
)

func idxRC(r, c int) int { return r*(r+1)/2 + c }

func init() {
	for r := 0; r < Rows; r++ {
		for c := 0; c <= r; c++ {
			i := idxRC(r, c)
			rowOf[i], colOf[i] = r, c
			add := func(rr, cc int) {
				if rr >= 0 && rr < Rows && cc >= 0 && cc <= rr {
					nbr[i] = append(nbr[i], int8(idxRC(rr, cc)))
					nbMask[i] |= 1 << idxRC(rr, cc)
				}
			}
			add(r-1, c-1)
			add(r-1, c)
			add(r, c-1)
			add(r, c+1)
			add(r+1, c)
			add(r+1, c+1)
			deg[i] = int8(len(nbr[i]))
		}
	}
	// Barycentric symmetries (same construction as pkg/blackhole/bary_coord.go).
	type bary [3]int
	to := make([]bary, Cells)
	from := map[bary]int{}
	for r := 0; r < Rows; r++ {
		for c := 0; c <= r; c++ {
			b := bary{Rows - 1 - r, r - c, c}
			to[idxRC(r, c)] = b
			from[b] = idxRC(r, c)
		}
	}
	perms := []func(bary) bary{
		func(b bary) bary { return b },
		func(b bary) bary { return bary{b[2], b[0], b[1]} },
		func(b bary) bary { return bary{b[1], b[2], b[0]} },
		func(b bary) bary { return bary{b[0], b[2], b[1]} },
		func(b bary) bary { return bary{b[2], b[1], b[0]} },
		func(b bary) bary { return bary{b[1], b[0], b[2]} },
	}
	for s, p := range perms {
		for i := 0; i < Cells; i++ {
			symMap[s][i] = int8(from[p(to[i])])
		}
	}
	rng := rand.New(rand.NewSource(7))
	for i := range zPiece {
		for j := range zPiece[i] {
			zPiece[i][j] = rng.Uint64()
		}
	}
	for i := range zScore {
		zScore[i] = rng.Uint64()
	}
}

// Board is a value type (cheap to copy: ~100 bytes) with incremental Undo.
type Board struct {
	Cell  [Cells]int8  // signed piece value, 0 = empty
	Open  [Cells]int8  // number of empty neighbours
	Hist  [Plies]int8  // cells played, in order
	Ply   int8         // pieces placed so far
	Score int16        // locked score: sum of signed values of safe pieces (P1-positive)
	Empty uint32       // bitmask of empty cells
	H     [NSym]uint64 // zobrist hash under each symmetry (score folded in at read time)
}

func NewBoard() Board {
	var b Board
	b.Empty = 1<<Cells - 1
	for i := 0; i < Cells; i++ {
		b.Open[i] = deg[i]
	}
	return b
}

// Mover returns +1 if P1 moves next, -1 for P2.
func (b *Board) Mover() int8 {
	if b.Ply%2 == 0 {
		return 1
	}
	return -1
}

// NextVal is the signed value of the next piece to be placed.
func (b *Board) NextVal() int8 { return b.Mover() * (b.Ply/2 + 1) }

func (b *Board) Over() bool { return b.Ply >= Plies }

func (b *Board) hashToggle(c int8, code int) {
	for s := 0; s < NSym; s++ {
		b.H[s] ^= zPiece[symMap[s][c]][code]
	}
}

func (b *Board) Play(c int8) {
	v := b.NextVal()
	b.Hist[b.Ply] = c
	b.Ply++
	b.Cell[c] = v
	b.Empty &^= 1 << c
	if b.Open[c] == 0 {
		b.Score += int16(v)
		b.hashToggle(c, 21)
	} else {
		b.hashToggle(c, int(v)+10)
	}
	for _, n := range nbr[c] {
		b.Open[n]--
		if b.Open[n] == 0 && b.Cell[n] != 0 {
			b.Score += int16(b.Cell[n])
			b.hashToggle(n, int(b.Cell[n])+10)
			b.hashToggle(n, 21)
		}
	}
}

func (b *Board) Undo() {
	b.Ply--
	c := b.Hist[b.Ply]
	for _, n := range nbr[c] {
		if b.Open[n] == 0 && b.Cell[n] != 0 {
			b.Score -= int16(b.Cell[n])
			b.hashToggle(n, int(b.Cell[n])+10)
			b.hashToggle(n, 21)
		}
		b.Open[n]++
	}
	v := b.Cell[c]
	if b.Open[c] == 0 {
		b.Score -= int16(v)
		b.hashToggle(c, 21)
	} else {
		b.hashToggle(c, int(v)+10)
	}
	b.Cell[c] = 0
	b.Empty |= 1 << c
}

// Key is the canonical (symmetry-reduced) position hash, including locked score.
func (b *Board) Key() uint64 {
	m := b.H[0]
	for s := 1; s < NSym; s++ {
		if b.H[s] < m {
			m = b.H[s]
		}
	}
	return m ^ zScore[uint8(b.Score)]
}

func (b *Board) Moves(buf []int8) []int8 {
	buf = buf[:0]
	for m := b.Empty; m != 0; m &= m - 1 {
		buf = append(buf, int8(bits.TrailingZeros32(m)))
	}
	return buf
}

func popcount(x uint32) int { return bits.OnesCount32(x) }
