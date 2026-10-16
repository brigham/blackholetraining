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

func pairVal(c0 int8, s0 int, c1 int8, s1 int) int {
	m := s0
	if s1 < m {
		m = s1
	}
	if nbMask[c0]&(1<<c1) != 0 {
		m += 10
	}
	return m
}

func triVal(c0 int8, s0 int, c1 int8, s1 int, c2 int8, s2 int) int {
	a01 := int((nbMask[c0] >> c1) & 1) * 10
	a02 := int((nbMask[c0] >> c2) & 1) * 10
	a12 := int((nbMask[c1] >> c2) & 1) * 10
	best := pairVal(c1, s1-a01, c2, s2-a02)
	if v := pairVal(c0, s0-a01, c2, s2-a12); v > best {
		best = v
	}
	if v := pairVal(c0, s0-a02, c1, s1-a12); v > best {
		best = v
	}
	return best
}

func quadVal(cs [4]int8, ss [4]int, alpha int) int {
	best := Inf
	for i := 0; i < 4; i++ {
		var rc [3]int8
		var rs [3]int
		k := 0
		mask := nbMask[cs[i]]
		for j := 0; j < 4; j++ {
			if j == i {
				continue
			}
			rc[k] = cs[j]
			rs[k] = ss[j] + int((mask>>cs[j])&1)*9
			k++
		}
		if v := triVal(rc[0], rs[0], rc[1], rs[1], rc[2], rs[2]); v < best {
			best = v
			if best <= alpha {
				return best
			}
		}
	}
	return best
}

// Solve returns the exact minimax value if it lies in (alpha,beta); otherwise a
// bound on the correct side (fail-soft).
func Solve(b *Board, alpha, beta int) int {
	if b.Ply >= Plies {
		return int(b.Score)
	}
	if b.Ply >= Plies-4 {
		var cs [5]int8
		var ss [5]int
		n := 0
		for m := b.Empty; m != 0; m &= m - 1 {
			c := int8(trailing(m))
			cs[n] = c
			ss[n] = holeScore(b, c)
			n++
		}
		switch n {
		case 2:
			return pairVal(cs[0], ss[0], cs[1], ss[1])
		case 3:
			return triVal(cs[0], ss[0], cs[1], ss[1], cs[2], ss[2])
		case 4:
			return quadVal([4]int8{cs[0], cs[1], cs[2], cs[3]}, [4]int{ss[0], ss[1], ss[2], ss[3]}, alpha)
		case 5:
			best := -Inf
			for i := 0; i < 5; i++ {
				var rc [4]int8
				var rs [4]int
				k := 0
				mask := nbMask[cs[i]]
				for j := 0; j < 5; j++ {
					if j == i {
						continue
					}
					rc[k] = cs[j]
					rs[k] = ss[j] - int((mask>>cs[j])&1)*9
					k++
				}
				if v := quadVal(rc, rs, alpha); v > best {
					best = v
					if v > alpha {
						alpha = v
						if alpha >= beta {
							return best
						}
					}
				}
			}
			return best
		}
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
