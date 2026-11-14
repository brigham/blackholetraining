package main

import (
	"fmt"
	"math/rand"
	"strconv"
	"strings"
)

// PhaseBot is a small heuristic player built from the game-phase study
// (docs/strategy-compression-report.md, addenda E–G):
//
//   - book (optional): plies 0..5 play a book-optimal move;
//   - early game (ply < Switch1 for P1, < Switch2 for P2): take an empty
//     corner; else complete the ring around one of your own pieces; ties go
//     to the cell with the fewest empty neighbours;
//   - midgame: fill the opponent's cheapest hole, i.e. the empty cell whose
//     current hole score is best for the opponent. P1 adds Expose × (its
//     piece) × (the cell's empty neighbours) to that cost: the score its own
//     piece hands to the neighbouring holes. Ties go to the plain cheapest
//     hole, then the fewest empty neighbours;
//   - endgame (at most Tail empty cells before the move): exact.
//
// Remaining ties are broken by a hash of the position and Seed, so a bot is
// deterministic for a fixed seed (as Strategy requires) but varies by game.
type PhaseBot struct {
	Switch1 int // P1's first midgame ply
	Switch2 int // P2's first midgame ply
	Expose  int // P1's weight on piece × empty neighbours (0 = plain cheapest hole)
	Tail    int
	Book    bool
	Seed    int64
}

func defaultPhaseBot() PhaseBot { return PhaseBot{Switch1: 6, Switch2: 10, Expose: 1, Tail: 4} }

func (p PhaseBot) Name() string {
	n := fmt.Sprintf("phase:switch1=%d,switch2=%d,expose=%d,tail=%d", p.Switch1, p.Switch2, p.Expose, p.Tail)
	if p.Book {
		n += ",book=1"
	}
	return n
}

func (p PhaseBot) WithSeed(s int64) Strategy { p.Seed = s; return p }

func (p PhaseBot) Choose(b *Board) int8 {
	return pickTie(b, p.Seed, p.candidates(b))
}

// candidates returns the moves the bot considers equally good.
func (p PhaseBot) candidates(b *Board) []int8 {
	if p.Book && b.Ply <= 5 {
		if vals, ok := BookChildValues(b); ok {
			return optimalMoves(b, vals)
		}
	}
	if Cells-int(b.Ply) <= p.Tail {
		return optimalMoves(b, exactChildValues(b))
	}
	if int(b.Ply) < p.switchPly(b) {
		return earlyMoves(b)
	}
	if b.Mover() > 0 && p.Expose != 0 {
		return exposedHoleMoves(b, p.Expose)
	}
	return cheapestHoleMoves(b)
}

// switchPly is the mover's first midgame ply.
func (p PhaseBot) switchPly(b *Board) int {
	if b.Mover() > 0 {
		return p.Switch1
	}
	return p.Switch2
}

// earlyMoves: empty corners; else moves that complete the ring around an own
// piece (it can then never touch the hole); else anything. Non-corner sets are
// narrowed to the fewest empty neighbours.
func earlyMoves(b *Board) []int8 {
	var corners, seal, all []int8
	s := b.Mover()
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		all = append(all, c)
		if deg[c] == 2 {
			corners = append(corners, c)
		}
		for _, x := range nbr[c] {
			if b.Open[x] == 1 && b.Cell[x]*s > 0 {
				seal = append(seal, c)
				break
			}
		}
	}
	if len(corners) > 0 {
		return corners
	}
	if len(seal) > 0 {
		return fewestOpen(b, seal)
	}
	return fewestOpen(b, all)
}

// holeScore is P1's margin if empty cell e were the hole now.
func holeScore(b *Board, e int8) int {
	t := 0
	for _, x := range nbr[e] {
		t -= int(b.Cell[x])
	}
	return t
}

// cheapestHoleMoves: the empty cells where the hole would currently be best
// for the opponent (lowest P1 margin when P1 moves, highest when P2 moves).
func cheapestHoleMoves(b *Board) []int8 {
	s := int(b.Mover())
	best := 1 << 30
	var out []int8
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		v := s * holeScore(b, c)
		if v < best {
			best, out = v, out[:0]
		}
		if v == best {
			out = append(out, c)
		}
	}
	return fewestOpen(b, out)
}

// exposedHoleMoves: the cheapest hole, counting the mover's own piece against
// it: cost(X) = mover's margin if X were the hole + w·v·(empty neighbours of
// X), minimised. Ties go to the plain cheapest hole, then fewest empty
// neighbours.
func exposedHoleMoves(b *Board, w int) []int8 {
	s := int(b.Mover())
	v := int(b.Ply/2 + 1)
	best := 1 << 30
	var out []int8
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		x := s*holeScore(b, c) + w*v*int(b.Open[c])
		if x < best {
			best, out = x, out[:0]
		}
		if x == best {
			out = append(out, c)
		}
	}
	best = 1 << 30
	var cheap []int8
	for _, c := range out {
		x := s * holeScore(b, c)
		if x < best {
			best, cheap = x, cheap[:0]
		}
		if x == best {
			cheap = append(cheap, c)
		}
	}
	return fewestOpen(b, cheap)
}

func fewestOpen(b *Board, cs []int8) []int8 {
	min := int8(127)
	var out []int8
	for _, c := range cs {
		if b.Open[c] < min {
			min, out = b.Open[c], out[:0]
		}
		if b.Open[c] == min {
			out = append(out, c)
		}
	}
	return out
}

// exactChildValues solves every legal move (Inf for illegal), using the book
// where it applies.
func exactChildValues(b *Board) [Cells]int8 {
	var v [Cells]int8
	for i := range v {
		v[i] = Inf
	}
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		b.Play(c)
		v[c] = int8(FastValue(b))
		b.Undo()
	}
	return v
}

// optimalMoves returns the moves with the best child value for the mover.
func optimalMoves(b *Board, vals [Cells]int8) []int8 {
	s := int(b.Mover())
	best := -1 << 30
	var out []int8
	for c, v := range vals {
		if v == Inf {
			continue
		}
		if s*int(v) > best {
			best, out = s*int(v), out[:0]
		}
		if s*int(v) == best {
			out = append(out, int8(c))
		}
	}
	return out
}

// pickTie chooses deterministically from cs given the position and a seed.
func pickTie(b *Board, seed int64, cs []int8) int8 {
	if len(cs) == 1 || seed == 0 {
		return cs[0]
	}
	h := b.H[0] ^ uint64(seed)*0x9e3779b97f4a7c15
	h ^= h >> 31
	h *= 0xbf58476d1ce4e5b9
	h ^= h >> 29
	return cs[h%uint64(len(cs))]
}

// RandomStrat plays a uniformly random legal move (seeded per position).
type RandomStrat struct{ Seed int64 }

func (RandomStrat) Name() string                { return "random" }
func (r RandomStrat) WithSeed(s int64) Strategy { return RandomStrat{s} }
func (r RandomStrat) Choose(b *Board) int8 {
	return pickTie(b, r.Seed|1, b.Moves(nil))
}

// PerfectStrat plays an optimal move, chosen at random among optimal moves.
// Past the book it finds the value once, then tests children in random order
// with a narrow window around it, so it rarely has to solve every child.
type PerfectStrat struct{ Seed int64 }

func (PerfectStrat) Name() string                { return "perfect" }
func (p PerfectStrat) WithSeed(s int64) Strategy { return PerfectStrat{s} }
func (p PerfectStrat) Choose(b *Board) int8 {
	if b.Ply <= 5 {
		if vals, ok := BookChildValues(b); ok {
			return pickTie(b, p.Seed|1, optimalMoves(b, vals))
		}
	}
	v := FastValue(b)
	max := b.Mover() > 0
	ms := b.Moves(nil)
	rng := rand.New(rand.NewSource(int64(b.H[0]) ^ p.Seed))
	rng.Shuffle(len(ms), func(i, j int) { ms[i], ms[j] = ms[j], ms[i] })
	for _, c := range ms {
		b.Play(c)
		var ok bool
		if max {
			ok = FastSolve(b, v-1, v) >= v
		} else {
			ok = FastSolve(b, v, v+1) <= v
		}
		b.Undo()
		if ok {
			return c
		}
	}
	panic("perfect: no move reaches the position value")
}

// NoisyStrat mimics the web app's Easy opponent: a perfect move, except that
// with probability Pct% it plays a random other move instead.
type NoisyStrat struct {
	Pct  int
	Seed int64
}

func (n NoisyStrat) Name() string              { return fmt.Sprintf("noisy:%d", n.Pct) }
func (n NoisyStrat) WithSeed(s int64) Strategy { n.Seed = s; return n }
func (n NoisyStrat) Choose(b *Board) int8 {
	best := PerfectStrat{n.Seed}.Choose(b)
	rng := rand.New(rand.NewSource(int64(b.H[0]) ^ n.Seed ^ 0x2545f491))
	if rng.Intn(100) >= n.Pct {
		return best
	}
	var others []int8
	for _, c := range b.Moves(nil) {
		if c != best {
			others = append(others, c)
		}
	}
	if len(others) == 0 {
		return best
	}
	return others[rng.Intn(len(others))]
}

// Seeded strategies get a fresh seed per game in `match`.
type Seeded interface {
	WithSeed(int64) Strategy
}

// parsePhaseBot parses "phase" or e.g. "phase:switch=10,expose=0,tail=4,book=1"
// (switch sets both seats; switch1/switch2 set one).
func parsePhaseBot(name string) (Strategy, bool) {
	if name != "phase" && !strings.HasPrefix(name, "phase:") {
		return nil, false
	}
	p := defaultPhaseBot()
	for _, kv := range strings.Split(strings.TrimPrefix(strings.TrimPrefix(name, "phase"), ":"), ",") {
		if kv == "" {
			continue
		}
		k, v, _ := strings.Cut(kv, "=")
		n, err := strconv.Atoi(v)
		if err != nil {
			panic(fmt.Sprintf("bad phase option %q", kv))
		}
		switch k {
		case "switch":
			p.Switch1, p.Switch2 = n, n
		case "switch1":
			p.Switch1 = n
		case "switch2":
			p.Switch2 = n
		case "expose":
			p.Expose = n
		case "tail":
			p.Tail = n
		case "book":
			p.Book = n != 0
		default:
			panic(fmt.Sprintf("unknown phase option %q", k))
		}
	}
	return p, true
}

// NightmareStrat mimics the web app's Nightmare opponent (chooseAIMove in
// black-hole-ts/src/ModelLoader.tsx): an optimal move, and among optimal moves
// the one that leaves the other side the worst best reply and then the fewest
// replies achieving it, i.e. the fewest ways to keep the value. The app does
// this wherever its book has the grandchildren; here it is done through ply 4
// (grandchildren at ply 6 from the book), and later moves are PerfectStrat's.
type NightmareStrat struct{ Seed int64 }

func (NightmareStrat) Name() string                { return "nightmare" }
func (n NightmareStrat) WithSeed(s int64) Strategy { return NightmareStrat{s} }
func (n NightmareStrat) Choose(b *Board) int8 {
	if b.Ply > 4 {
		return PerfectStrat{n.Seed}.Choose(b)
	}
	vals, ok := BookChildValues(b)
	if !ok {
		return PerfectStrat{n.Seed}.Choose(b)
	}
	opp := -int(b.Mover())
	bestU, bestN := 1<<30, 1<<30
	var out []int8
	for _, c := range optimalMoves(b, vals) {
		b.Play(c)
		cv, ok := BookChildValues(b)
		if !ok {
			cv = exactChildValues(b)
		}
		b.Undo()
		u, cnt := -1<<30, 0
		for _, v := range cv {
			if v == Inf {
				continue
			}
			if w := opp * int(v); w > u {
				u, cnt = w, 1
			} else if w == u {
				cnt++
			}
		}
		if u < bestU || (u == bestU && cnt < bestN) {
			bestU, bestN, out = u, cnt, out[:0]
		}
		if u == bestU && cnt == bestN {
			out = append(out, c)
		}
	}
	return pickTie(b, n.Seed|1, out)
}
