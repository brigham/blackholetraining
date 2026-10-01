package main

import "fmt"

// Eval scores a non-terminal position, P1-positive. It is the strategy's
// "rules" when the lookahead horizon does not reach the end of the game.
type Eval interface {
	Eval(b *Board) int
	Name() string
}

// SearchStrat: at each own move, alpha-beta over L further plies (after the
// candidate move); horizon positions scored by E, terminals exactly.
// Ties: first move in `order` (degree desc, index asc). L>=Plies-1-ply ⇒ exact.
type SearchStrat struct {
	L int
	E Eval
}

func (s SearchStrat) Name() string { return fmt.Sprintf("search(L=%d,%s)", s.L, s.E.Name()) }

func (s SearchStrat) Choose(b *Board) int8 {
	max := b.Mover() > 0
	best, bm := -1<<30, int8(-1)
	for _, c := range order {
		if b.Empty&(1<<c) == 0 {
			continue
		}
		b.Play(c)
		// maximise own-perspective value; alpha-beta with bound on "best".
		v := s.ab(b, s.L, -1<<30, 1<<30)
		b.Undo()
		if !max {
			v = -v
		}
		if v > best {
			best, bm = v, c
		}
	}
	return bm
}

// ab returns the P1-positive depth-limited minimax value.
func (s SearchStrat) ab(b *Board, depth int, alpha, beta int) int {
	if b.Over() {
		return 10 * int(b.Score) // evals are in tenths of a point
	}
	if depth == 0 {
		return s.E.Eval(b)
	}
	if b.Mover() > 0 {
		v := -1 << 30
		for _, c := range order {
			if b.Empty&(1<<c) == 0 {
				continue
			}
			b.Play(c)
			r := s.ab(b, depth-1, alpha, beta)
			b.Undo()
			if r > v {
				v = r
				if v > alpha {
					alpha = v
				}
				if alpha >= beta {
					break
				}
			}
		}
		return v
	}
	v := 1 << 30
	for _, c := range order {
		if b.Empty&(1<<c) == 0 {
			continue
		}
		b.Play(c)
		r := s.ab(b, depth-1, alpha, beta)
		b.Undo()
		if r < v {
			v = r
			if v < beta {
				beta = v
			}
			if alpha >= beta {
				break
			}
		}
	}
	return v
}

type lockedEval struct{}

func (lockedEval) Name() string       { return "locked" }
func (lockedEval) Eval(b *Board) int { return 10 * int(b.Score) }
