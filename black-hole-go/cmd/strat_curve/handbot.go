package main

import (
	"fmt"
	"strconv"
	"strings"
)

// HandBot plays rules a person can apply at the board without search
// (docs/human-strategy.md). Each seat has an ordered list of keys; the move
// minimising the keys lexicographically is played, remaining ties by seed.
//
// The default, "hand", is the recommended hand strategy, one rule for both
// seats and the whole game: play the quietest cell (fewest empty neighbours),
// and among equally quiet cells the mover's worst hole. No exact endgame.
//
// Keys (all from the mover's point of view, for an empty cell X):
//
//	open     empty cells touching X ("quiet" cells have few)
//	hole     mover's margin if X were the hole now (the mover's worst hole is lowest)
//	expo     hole + piece × open: the worst hole, charging the new piece to each
//	         empty neighbour it would touch
//	corner   0 for a corner, 1 otherwise
//	ring     0 if the move completes the ring around one of the mover's pieces
//	deg      board degree of X (2 corner, 4 edge, 6 interior)
//	own      mover's pieces touching X (count)
//	opp      opponent's pieces touching X (count)
//	nbhole   sum of the mover's hole margins over X's empty neighbours
//	maxnb    best (for the mover) hole margin among X's empty neighbours
//	near     graph distance from X to the nearest piece of either side, capped
//	         at 3 (3 on an empty board); "-near" plays as far from the pieces
//	         as possible
//
// A leading '-' maximises a key. Corner > 0 first takes any empty corner while
// ply <= Corner-1. With at most Late empty cells a seat switches to its late
// key list (P1Late/P2Late) if it has one. With at most Tail empty cells the
// bot plays exactly; with at most Read (>Tail) empty cells it reads exactly
// only among its Beam best moves by the keys ("check your top candidates").
type HandBot struct {
	P1, P2         []handKey
	P1Late, P2Late []handKey // used with at most Late empty cells (nil = no switch)
	Late           int
	Corner         int // take an empty corner while ply < Corner
	Tail           int
	Read           int
	Beam           int
	Seed           int64
	name           string
}

type handKey struct {
	name string
	sign int
}

func handKeyValue(b *Board, c int8, name string) int {
	s := int(b.Mover())
	switch name {
	case "open":
		return int(b.Open[c])
	case "hole":
		return s * holeScore(b, c)
	case "expo":
		return s*holeScore(b, c) + int(b.Ply/2+1)*int(b.Open[c])
	case "corner":
		if deg[c] == 2 {
			return 0
		}
		return 1
	case "ring":
		for _, x := range nbr[c] {
			if b.Open[x] == 1 && int(b.Cell[x])*s > 0 {
				return 0
			}
		}
		return 1
	case "deg":
		return int(deg[c])
	case "near":
		d := int8(3)
		for i := int8(0); i < Cells; i++ {
			if b.Cell[i] != 0 && dist[c][i] < d {
				d = dist[c][i]
			}
		}
		return int(d)
	case "own", "opp":
		n := 0
		for _, x := range nbr[c] {
			if v := int(b.Cell[x]) * s; (name == "own" && v > 0) || (name == "opp" && v < 0) {
				n++
			}
		}
		return n
	case "nbhole", "maxnb":
		t, mx := 0, -99
		for _, e := range nbr[c] {
			if b.Empty&(1<<e) != 0 {
				u := s * holeScore(b, e)
				t += u
				if u > mx {
					mx = u
				}
			}
		}
		if name == "nbhole" {
			return t
		}
		return mx
	}
	panic("unknown hand key " + name)
}

func (h HandBot) Name() string              { return h.name }
func (h HandBot) WithSeed(s int64) Strategy { h.Seed = s; return h }
func (h HandBot) Choose(b *Board) int8      { return pickTie(b, h.Seed, h.Candidates(b)) }

func (h HandBot) Branch(b *Board) string {
	n := Cells - int(b.Ply)
	switch {
	case n <= h.Tail:
		return "exact"
	case n <= h.Read:
		return "read"
	case int(b.Ply) < h.Corner && hasEmptyCorner(b):
		return "corner"
	}
	return "keys"
}

// ranked returns the legal moves grouped by key tuple, best group first.
func (h HandBot) ranked(b *Board) [][]int8 {
	keys, late := h.P1, h.P1Late
	if b.Mover() < 0 {
		keys, late = h.P2, h.P2Late
	}
	if late != nil && Cells-int(b.Ply) <= h.Late {
		keys = late
	}
	type mv struct {
		c int8
		k []int
	}
	var ms []mv
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		k := make([]int, len(keys))
		for i, key := range keys {
			k[i] = key.sign * handKeyValue(b, c, key.name)
		}
		ms = append(ms, mv{c, k})
	}
	less := func(a, b []int) int {
		for i := range a {
			if a[i] != b[i] {
				if a[i] < b[i] {
					return -1
				}
				return 1
			}
		}
		return 0
	}
	for i := 1; i < len(ms); i++ {
		for j := i; j > 0 && less(ms[j].k, ms[j-1].k) < 0; j-- {
			ms[j], ms[j-1] = ms[j-1], ms[j]
		}
	}
	var out [][]int8
	for i, m := range ms {
		if i == 0 || less(ms[i-1].k, m.k) != 0 {
			out = append(out, nil)
		}
		out[len(out)-1] = append(out[len(out)-1], m.c)
	}
	return out
}

func (h HandBot) Candidates(b *Board) []int8 {
	n := Cells - int(b.Ply)
	if n <= h.Tail {
		return optimalMoves(b, exactChildValues(b))
	}
	if int(b.Ply) < h.Corner && hasEmptyCorner(b) {
		var cs []int8
		for _, c := range []int8{0, 15, 20} {
			if b.Empty&(1<<c) != 0 {
				cs = append(cs, c)
			}
		}
		return cs
	}
	groups := h.ranked(b)
	if n > h.Read {
		return groups[0]
	}
	// Read exactly among the Beam best moves (whole tie groups are kept, so
	// the result does not depend on move order).
	var short []int8
	for _, g := range groups {
		if len(short) >= h.Beam {
			break
		}
		short = append(short, g...)
	}
	s := int(b.Mover())
	best := -1 << 30
	var out []int8
	for _, c := range short {
		b.Play(c)
		v := s * FastValue(b)
		b.Undo()
		if v > best {
			best, out = v, out[:0]
		}
		if v == best {
			out = append(out, c)
		}
	}
	return out
}

func parseHandKeys(s string) []handKey {
	var out []handKey
	for _, f := range strings.Split(s, "+") {
		if f == "" {
			continue
		}
		k := handKey{f, 1}
		if strings.HasPrefix(f, "-") {
			k = handKey{f[1:], -1}
		}
		b := NewBoard()
		handKeyValue(&b, 0, k.name) // panics on an unknown key
		out = append(out, k)
	}
	return out
}

// parseHandBot parses "hand" (the recommended rule) or e.g.
// "hand:p1=open+hole,p2=open+hole,p2late=hole+open,late=9,corner=1,tail=3,read=6,beam=2".
func parseHandBot(name string) (Strategy, bool) {
	if name != "hand" && !strings.HasPrefix(name, "hand:") {
		return nil, false
	}
	h := HandBot{P1: parseHandKeys("open+hole"), P2: parseHandKeys("open+hole"), Beam: 2, name: name}
	for _, kv := range strings.Split(strings.TrimPrefix(strings.TrimPrefix(name, "hand"), ":"), ",") {
		if kv == "" {
			continue
		}
		k, v, _ := strings.Cut(kv, "=")
		switch k {
		case "p1":
			h.P1 = parseHandKeys(v)
			continue
		case "p2":
			h.P2 = parseHandKeys(v)
			continue
		case "p1late":
			h.P1Late = parseHandKeys(v)
			continue
		case "p2late":
			h.P2Late = parseHandKeys(v)
			continue
		}
		n, err := strconv.Atoi(v)
		if err != nil {
			panic(fmt.Sprintf("bad hand option %q", kv))
		}
		switch k {
		case "corner":
			h.Corner = n
		case "late":
			h.Late = n
		case "tail":
			h.Tail = n
		case "read":
			h.Read = n
		case "beam":
			h.Beam = n
		default:
			panic(fmt.Sprintf("unknown hand option %q", k))
		}
	}
	return h, true
}
