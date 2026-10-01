package main

import (
	"math/bits"
	"os"
	"strconv"
	"sync/atomic"
)

// Exact alpha-beta solver with a shared lockless transposition table storing
// [lo,hi] bounds. Values are final margins, P1-positive.

const Inf = 127

var (
	ttBits = envInt("TT_BITS", 26)
	ttMask = uint64(1)<<ttBits - 1
	tt     = make([]uint64, 1<<ttBits)
	nodes  atomic.Uint64
)

func envInt(k string, d int) int {
	if v, err := strconv.Atoi(os.Getenv(k)); err == nil {
		return v
	}
	return d
}

func ttGet(key uint64) (lo, hi int, mv int8, ok bool) {
	w := atomic.LoadUint64(&tt[key&ttMask])
	if w == 0 || w>>21 != key>>21 {
		return -Inf, Inf, -1, false
	}
	return int(w&0xff) - 128, int(w>>8&0xff) - 128, int8(w>>16&0x1f) - 1, true
}

func ttPut(key uint64, lo, hi int, mv int8) {
	w := key>>21<<21 | uint64(mv+1)<<16 | uint64(hi+128)<<8 | uint64(lo+128)
	atomic.StoreUint64(&tt[key&ttMask], w)
}

// order: interior first (degree 6, 4, 2), matching pkg/blackhole's static order.
var order []int8

func init() {
	for _, d := range []int8{6, 4, 2} {
		for i := 0; i < Cells; i++ {
			if deg[i] == d {
				order = append(order, int8(i))
			}
		}
	}
}

// Solve returns the exact minimax value if it lies in (alpha,beta); otherwise a
// bound on the correct side (fail-soft).
func Solve(b *Board, alpha, beta int) int {
	if b.Ply >= Plies {
		return int(b.Score)
	}
	if b.Ply == Plies-1 { // P2's last piece: choose which of 2 cells stays the hole
		best := Inf
		for m := b.Empty; m != 0; m &= m - 1 {
			c := int8(trailing(m))
			b.Play(c)
			if s := int(b.Score); s < best {
				best = s
			}
			b.Undo()
		}
		return best
	}
	key := b.Key()
	lo, hi, ttm, _ := ttGet(key)
	if lo >= beta {
		return lo
	}
	if hi <= alpha {
		return hi
	}
	if lo == hi {
		return lo
	}
	if lo > alpha {
		alpha = lo
	}
	if hi < beta {
		beta = hi
	}
	a0, b0 := alpha, beta
	max := b.Mover() > 0
	best := -Inf
	if !max {
		best = Inf
	}
	bestMv := int8(-1)
	try := func(c int8) bool {
		b.Play(c)
		v := Solve(b, alpha, beta)
		b.Undo()
		if max {
			if v > best {
				best, bestMv = v, c
				if v > alpha {
					alpha = v
				}
			}
		} else if v < best {
			best, bestMv = v, c
			if v < beta {
				beta = v
			}
		}
		return alpha >= beta
	}
	cut := false
	if ttm >= 0 && b.Empty&(1<<ttm) != 0 {
		cut = try(ttm)
	}
	if !cut {
		for _, c := range order {
			if c == ttm || b.Empty&(1<<c) == 0 {
				continue
			}
			if try(c) {
				break
			}
		}
	}
	nlo, nhi := -Inf, Inf
	if best <= a0 {
		nhi = best
	} else if best >= b0 {
		nlo = best
	} else {
		nlo, nhi = best, best
	}
	// merge with previous bounds
	if nlo < lo {
		nlo = lo
	}
	if nhi > hi {
		nhi = hi
	}
	ttPut(key, nlo, nhi, bestMv)
	return best
}

// Value is the exact game value of b.
func Value(b *Board) int { return Solve(b, -Inf, Inf) }

// AtLeast reports whether value(b) >= t using a null window.
func AtLeast(b *Board, t int) bool { return Solve(b, t-1, t) >= t }

func trailing(m uint32) int { return bits.TrailingZeros32(m) }
