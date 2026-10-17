package main

import (
	"fmt"
	"strconv"
	"strings"
)

// dist[i][j] is the shortest-path graph distance between cell i and cell j.
var dist [Cells][Cells]int8

func init() {
	for i := 0; i < Cells; i++ {
		for j := 0; j < Cells; j++ {
			dist[i][j] = 99
		}
		dist[i][i] = 0
		q := []int8{int8(i)}
		for len(q) > 0 {
			cur := q[0]
			q = q[1:]
			for _, nb := range nbr[cur] {
				if dist[i][nb] > dist[i][cur]+1 {
					dist[i][nb] = dist[i][cur] + 1
					q = append(q, nb)
				}
			}
		}
	}
}

// numState is the sufficient-statistic Empty-Cell Numbers Game state:
//   - ply: current ply (0..20)
//   - empty: bitmask of empty cells
//   - n: number of empty cells (21 - ply)
//   - pot: incremental tactical potential (P1-positive)
//   - s: P1 margin if empty cell c were the hole right now (-sum of adjacent pieces)
//   - o: number of empty neighbors of cell c
type numState struct {
	ply   int8
	empty uint32
	n     int8
	pot   int
	s     [Cells]int16
	o     [Cells]int8
}

func newNumState(b *Board) numState {
	var st numState
	st.ply = b.Ply
	st.empty = b.Empty
	st.n = int8(Cells - int(b.Ply))
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		t := int16(0)
		for _, x := range nbr[c] {
			t -= int16(b.Cell[x])
		}
		st.s[c] = t
		st.o[c] = b.Open[c]
	}
	return st
}

// play advances the Empty-Cell Numbers Game by placing the current piece at c,
// updating each empty neighbor's hole score and open degree, and accumulating
// the tactical StepCost into pot:
//
//   StepCost(c) = 4*U(c) + (alpha*k + wo)*O[c] + wd*deg[c] + wn*sum_{e in N_E(c)} U(e)
//
// where U(e) = sig * s[e] is the mover's hole utility at empty cell e.
func (st numState) play(c int8, a1, a2, wo, wn, wd int) numState {
	ns := st
	k := int(st.ply/2 + 1)
	sig := int16(1)
	alpha := a1
	if st.ply&1 == 1 {
		sig = -1
		alpha = a2
	}
	v := sig * int16(k)
	oc := st.o[c]
	ns.ply = st.ply + 1
	ns.empty = st.empty &^ (1 << c)
	ns.n = st.n - 1
	ns.pot = st.pot - 4*int(st.s[c]) - int(sig)*(alpha*k+wo)*int(oc) - int(sig)*wd*int(deg[c])
	mask := nbMask[c] & ns.empty
	nbrSum := 0
	for m := mask; m != 0; m &= m - 1 {
		e := int8(trailing(m))
		nbrSum += int(st.s[e])
		ns.s[e] -= v
		ns.o[e]--
	}
	ns.pot -= int(sig) * wn * nbrSum
	return ns
}

func quintVal(cs [5]int8, ss [5]int, alpha, beta int) int {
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

func sextVal(cs [6]int8, ss [6]int, alpha, beta int) int {
	best := Inf
	for i := 0; i < 6; i++ {
		var rc [5]int8
		var rs [5]int
		k := 0
		mask := nbMask[cs[i]]
		for j := 0; j < 6; j++ {
			if j == i {
				continue
			}
			rc[k] = cs[j]
			rs[k] = ss[j] + int((mask>>cs[j])&1)*8
			k++
		}
		if v := quintVal(rc, rs, alpha, beta); v < best {
			best = v
			if v < beta {
				beta = v
				if alpha >= beta {
					return best
				}
			}
		}
	}
	return best
}

// solveExact solves the Empty-Cell Numbers Game exactly using closed-form
// 2..6 cell arithmetic and alpha-beta pruning above 6.
func (st numState) solveExact(alpha, beta int) int {
	switch st.n {
	case 1:
		c0 := int8(trailing(st.empty))
		return int(st.s[c0])
	case 2:
		m := st.empty
		c0 := int8(trailing(m))
		m &= m - 1
		c1 := int8(trailing(m))
		return pairVal(c0, int(st.s[c0]), c1, int(st.s[c1]))
	case 3:
		m := st.empty
		c0 := int8(trailing(m))
		m &= m - 1
		c1 := int8(trailing(m))
		m &= m - 1
		c2 := int8(trailing(m))
		return triVal(c0, int(st.s[c0]), c1, int(st.s[c1]), c2, int(st.s[c2]))
	case 4:
		var cs [4]int8
		var ss [4]int
		m := st.empty
		for i := 0; i < 4; i++ {
			c := int8(trailing(m))
			m &= m - 1
			cs[i] = c
			ss[i] = int(st.s[c])
		}
		return quadVal(cs, ss, alpha)
	case 5:
		var cs [5]int8
		var ss [5]int
		m := st.empty
		for i := 0; i < 5; i++ {
			c := int8(trailing(m))
			m &= m - 1
			cs[i] = c
			ss[i] = int(st.s[c])
		}
		return quintVal(cs, ss, alpha, beta)
	case 6:
		var cs [6]int8
		var ss [6]int
		m := st.empty
		for i := 0; i < 6; i++ {
			c := int8(trailing(m))
			m &= m - 1
			cs[i] = c
			ss[i] = int(st.s[c])
		}
		return sextVal(cs, ss, alpha, beta)
	}

	moves, k := st.orderedMoves(3, 2)
	if st.ply&1 == 0 {
		best := -Inf
		for i := 0; i < k; i++ {
			v := st.play(moves[i], 3, 4, 2, 1, 1).solveExact(alpha, beta)
			if v > best {
				best = v
				if v > alpha {
					alpha = v
					if alpha >= beta {
						break
					}
				}
			}
		}
		return best
	}
	best := Inf
	for i := 0; i < k; i++ {
		v := st.play(moves[i], 3, 4, 2, 1, 1).solveExact(alpha, beta)
		if v < best {
			best = v
			if v < beta {
				beta = v
				if alpha >= beta {
					break
				}
			}
		}
	}
	return best
}

// baseCost returns an integer cost (to minimize) for move ordering and tie-breaking.
// Weights w1, w2 are in quarters (w1=3 -> 0.75, w2=2 -> 0.50).
func (st numState) baseCost(c int8, w1, w2 int) int {
	sig := 1
	w := w1
	if st.ply&1 == 1 {
		sig = -1
		w = w2
	}
	piece := int(st.ply/2 + 1)
	u := sig * int(st.s[c])
	o := int(st.o[c])
	primary := 4*u + w*piece*o
	return primary*1024 + (u+128)*8 + o
}

func (st numState) orderedMoves(w1, w2 int) ([Cells]int8, int) {
	var ms [Cells]int8
	var costs [Cells]int
	k := 0
	for m := st.empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		ms[k] = c
		costs[k] = st.baseCost(c, w1, w2)
		k++
	}
	for i := 1; i < k; i++ {
		cm, cc := ms[i], costs[i]
		j := i - 1
		for j >= 0 && costs[j] > cc {
			ms[j+1] = ms[j]
			costs[j+1] = costs[j]
			j--
		}
		ms[j+1] = cm
		costs[j+1] = cc
	}
	return ms, k
}

func (st numState) searchTactical(depth, alpha, beta, w1, w2, a1, a2, wo, wn, wd int) int {
	if st.n <= 5 {
		return st.solveExact(-Inf, Inf) * 100
	}
	if depth <= 0 {
		return st.pot
	}
	moves, k := st.orderedMoves(w1, w2)
	if st.ply&1 == 0 {
		best := -1 << 29
		for i := 0; i < k; i++ {
			v := st.play(moves[i], a1, a2, wo, wn, wd).searchTactical(depth-1, alpha, beta, w1, w2, a1, a2, wo, wn, wd)
			if v > best {
				best = v
				if v > alpha {
					alpha = v
					if alpha >= beta {
						break
					}
				}
			}
		}
		return best
	}
	best := 1 << 29
	for i := 0; i < k; i++ {
		v := st.play(moves[i], a1, a2, wo, wn, wd).searchTactical(depth-1, alpha, beta, w1, w2, a1, a2, wo, wn, wd)
		if v < best {
			best = v
			if v < beta {
				beta = v
				if alpha >= beta {
					break
				}
			}
		}
	}
	return best
}

// RuleBot is a three-phase offline rule-based bot operating on the Empty-Cell
// Numbers Game (empty, s, o):
//
//  1. Opening corners (ply <= CornerMaxPly while an empty corner exists):
//     take an empty corner {0, 15, 20}, breaking ties by minimum mover-signed
//     sum of pieces within graph distance 3 (P1) or 2 (P2).
//  2. Midgame tactical lookahead (empty cells > Tail):
//     shallow minimax (Depth1 replies after P1's move, Depth2 replies after P2's
//     move) minimizing each player's StepCost:
//     StepCost(c) = 4*U(c) + (alpha*k + wo)*O[c] + wd*deg[c] + wn*sum_{e in N_E(c)} U(e).
//  3. Endgame exact numbers-game solver (empty cells <= Tail):
//     exact minimax over the remaining empty cells using closed-form 2..6 cell
//     arithmetic and alpha-beta pruning.
type RuleBot struct {
	CornerMaxPly int
	Depth1       int
	Depth2       int
	W1           int
	W2           int
	A1           int
	A2           int
	WO           int
	WN           int
	WD           int
	Tail         int
	Seed         int64
}

func defaultRuleBot() RuleBot {
	return RuleBot{
		CornerMaxPly: 3,
		Depth1:       1,
		Depth2:       2,
		W1:           3,
		W2:           2,
		A1:           3,
		A2:           4,
		WO:           2,
		WN:           1,
		WD:           1,
		Tail:         11,
	}
}

func (r RuleBot) Name() string {
	return fmt.Sprintf("rule:c=%d,d1=%d,d2=%d,a1=%d,a2=%d,wo=%d,wn=%d,wd=%d,tail=%d",
		r.CornerMaxPly, r.Depth1, r.Depth2, r.A1, r.A2, r.WO, r.WN, r.WD, r.Tail)
}

func (r RuleBot) WithSeed(s int64) Strategy { r.Seed = s; return r }

func (r RuleBot) Choose(b *Board) int8 {
	return pickTie(b, r.Seed, r.Candidates(b))
}

func (r RuleBot) Branch(b *Board) string {
	if Cells-int(b.Ply) <= r.Tail {
		return "exact"
	}
	if int(b.Ply) <= r.CornerMaxPly && hasEmptyCorner(b) {
		return "corner"
	}
	return "tactical"
}

func hasEmptyCorner(b *Board) bool {
	return b.Empty&((1<<0)|(1<<15)|(1<<20)) != 0
}

func cornerCandidates(b *Board) []int8 {
	var corners []int8
	for _, c := range []int8{0, 15, 20} {
		if b.Empty&(1<<c) != 0 {
			corners = append(corners, c)
		}
	}
	if len(corners) <= 1 || b.Ply == 0 {
		return corners
	}
	s := int(b.Mover())
	maxDist := int8(3)
	if s < 0 {
		maxDist = 2
	}
	best := 1 << 30
	var out []int8
	for _, c := range corners {
		score := 0
		for i := 0; i < Cells; i++ {
			if dist[c][i] <= maxDist {
				score += s * int(b.Cell[i])
			}
		}
		if score < best {
			best, out = score, out[:0]
		}
		if score == best {
			out = append(out, c)
		}
	}
	return out
}

func (r RuleBot) Candidates(b *Board) []int8 {
	st := newNumState(b)
	s := int(b.Mover())

	// 1. Exact numbers-game endgame when <= Tail empty cells remain.
	if int(st.n) <= r.Tail {
		moves, k := st.orderedMoves(r.W1, r.W2)
		var out []int8
		if s > 0 {
			best := -Inf
			for i := 0; i < k; i++ {
				c := moves[i]
				v := st.play(c, r.A1, r.A2, r.WO, r.WN, r.WD).solveExact(best-1, Inf)
				if v > best {
					best, out = v, out[:0]
				}
				if v == best {
					out = append(out, c)
				}
			}
		} else {
			best := Inf
			for i := 0; i < k; i++ {
				c := moves[i]
				v := st.play(c, r.A1, r.A2, r.WO, r.WN, r.WD).solveExact(-Inf, best+1)
				if v < best {
					best, out = v, out[:0]
				}
				if v == best {
					out = append(out, c)
				}
			}
		}
		return out
	}

	// 2. Opening corner rule.
	if int(b.Ply) <= r.CornerMaxPly && hasEmptyCorner(b) {
		return cornerCandidates(b)
	}

	// 3. Midgame numbers-game tactical evaluation.
	depth := r.Depth1
	if s < 0 {
		depth = r.Depth2
	}
	bestV := -1 << 30
	bestBase := 1 << 30
	var out []int8
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		v := s * st.play(c, r.A1, r.A2, r.WO, r.WN, r.WD).searchTactical(depth, -1<<29, 1<<29, r.W1, r.W2, r.A1, r.A2, r.WO, r.WN, r.WD)
		base := st.baseCost(c, r.W1, r.W2)
		if v > bestV || (v == bestV && base < bestBase) {
			bestV = v
			bestBase = base
			out = out[:0]
		}
		if v == bestV && base == bestBase {
			out = append(out, c)
		}
	}
	return out
}

func parseRuleBot(name string) (Strategy, bool) {
	if name != "rule" && !strings.HasPrefix(name, "rule:") {
		return nil, false
	}
	r := defaultRuleBot()
	for _, kv := range strings.Split(strings.TrimPrefix(strings.TrimPrefix(name, "rule"), ":"), ",") {
		if kv == "" {
			continue
		}
		k, v, _ := strings.Cut(kv, "=")
		n, err := strconv.Atoi(v)
		if err != nil {
			panic(fmt.Sprintf("bad rule option %q", kv))
		}
		switch k {
		case "c":
			r.CornerMaxPly = n
		case "d1":
			r.Depth1 = n
		case "d2":
			r.Depth2 = n
		case "w1":
			r.W1 = n
		case "w2":
			r.W2 = n
		case "a1":
			r.A1 = n
		case "a2":
			r.A2 = n
		case "wo":
			r.WO = n
		case "wn":
			r.WN = n
		case "wd":
			r.WD = n
		case "tail":
			r.Tail = n
		default:
			panic(fmt.Sprintf("unknown rule option %q", k))
		}
	}
	return r, true
}
