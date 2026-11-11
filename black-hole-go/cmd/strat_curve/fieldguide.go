package main

import (
	"fmt"
	"strconv"
	"strings"
)

// FieldGuideBot plays the "Human-Playable Field Guide" of
// docs/rulebot_strategy_guide.md §7 (as it stood before the hand-strategy
// study, docs/human-strategy.md) as literally as its wording allows, so the
// guide itself can be measured rather than the RuleBot it was derived from:
//
//   - turns 1-2 (plies 0-3): take an empty corner, the one nearest the
//     opponent's last piece;
//   - turns 3-7 (plies 4-13): (firefighter) if some empty cell would cost the
//     mover at least Fire points as the hole, fill the worst one; else
//     (anti-poison) avoid cells next to the mover's best positive hole; then
//     (low exposure) take the cell with the fewest empty neighbours;
//   - turns 8-10 (plies 14-19): keep the mover's best hole and fill the worst
//     of the others.
//
// Tail > 0 replaces the last Tail empty cells with exact play (the guide has
// no arithmetic endgame; Tail=0 is the guide as written).
type FieldGuideBot struct {
	Fire int
	Tail int
	Seed int64
}

func (f FieldGuideBot) Name() string              { return fmt.Sprintf("field:fire=%d,tail=%d", f.Fire, f.Tail) }
func (f FieldGuideBot) WithSeed(s int64) Strategy { f.Seed = s; return f }
func (f FieldGuideBot) Choose(b *Board) int8      { return pickTie(b, f.Seed, f.Candidates(b)) }

func (f FieldGuideBot) Branch(b *Board) string {
	switch {
	case Cells-int(b.Ply) <= f.Tail:
		return "exact"
	case b.Ply <= 3 && hasEmptyCorner(b):
		return "corner"
	case b.Ply <= 13:
		return "midgame"
	}
	return "funnel"
}

func (f FieldGuideBot) Candidates(b *Board) []int8 {
	if Cells-int(b.Ply) <= f.Tail {
		return optimalMoves(b, exactChildValues(b))
	}
	s := int(b.Mover())
	if b.Ply <= 3 && hasEmptyCorner(b) {
		var out []int8
		best := int8(99)
		for _, c := range []int8{0, 15, 20} {
			if b.Empty&(1<<c) == 0 {
				continue
			}
			d := int8(0)
			if b.Ply > 0 {
				d = dist[c][b.Hist[b.Ply-1]]
			}
			if d < best {
				best, out = d, out[:0]
			}
			if d == best {
				out = append(out, c)
			}
		}
		return out
	}
	all := b.Moves(nil)
	lo, hi := 1<<30, -1<<30
	for _, c := range all {
		u := s * holeScore(b, c)
		if u < lo {
			lo = u
		}
		if u > hi {
			hi = u
		}
	}
	extreme := func(cs []int8, want int) []int8 {
		var out []int8
		for _, c := range cs {
			if s*holeScore(b, c) == want {
				out = append(out, c)
			}
		}
		return out
	}
	if b.Ply <= 13 {
		if lo <= -f.Fire {
			return fewestOpen(b, extreme(all, lo))
		}
		cs := all
		if hi > 0 {
			var safe []int8
			for _, c := range all {
				poison := false
				for _, e := range nbr[c] {
					if b.Empty&(1<<e) != 0 && s*holeScore(b, e) == hi {
						poison = true
					}
				}
				if !poison {
					safe = append(safe, c)
				}
			}
			if len(safe) > 0 {
				cs = safe
			}
		}
		return fewestOpen(b, cs)
	}
	// Funnel: keep the best hole, fill the worst of the rest.
	var rest []int8
	kept := false
	for _, c := range all {
		if !kept && s*holeScore(b, c) == hi {
			kept = true
			continue
		}
		rest = append(rest, c)
	}
	lo = 1 << 30
	for _, c := range rest {
		if u := s * holeScore(b, c); u < lo {
			lo = u
		}
	}
	return fewestOpen(b, extreme(rest, lo))
}

func parseFieldGuideBot(name string) (Strategy, bool) {
	if name != "field" && !strings.HasPrefix(name, "field:") {
		return nil, false
	}
	f := FieldGuideBot{Fire: 3}
	for _, kv := range strings.Split(strings.TrimPrefix(strings.TrimPrefix(name, "field"), ":"), ",") {
		if kv == "" {
			continue
		}
		k, v, _ := strings.Cut(kv, "=")
		n, err := strconv.Atoi(v)
		if err != nil {
			panic(fmt.Sprintf("bad field option %q", kv))
		}
		switch k {
		case "fire":
			f.Fire = n
		case "tail":
			f.Tail = n
		default:
			panic(fmt.Sprintf("unknown field option %q", k))
		}
	}
	return f, true
}
