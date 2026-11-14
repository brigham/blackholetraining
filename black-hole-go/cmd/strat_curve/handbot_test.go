package main

import (
	"math/rand"
	"testing"
)

func mustHand(t *testing.T, name string) HandBot {
	t.Helper()
	s, ok := parseHandBot(name)
	if !ok {
		t.Fatalf("%q did not parse as a hand bot", name)
	}
	return s.(HandBot)
}

// The default is one rule for both seats: every candidate is a quietest cell.
func TestHandBotDefaultIsQuietest(t *testing.T) {
	rng := rand.New(rand.NewSource(4))
	h := mustHand(t, "hand")
	for i := 0; i < 300; i++ {
		b := randomBoard(rng, rng.Intn(20))
		for _, c := range h.Candidates(&b) {
			for m := b.Empty; m != 0; m &= m - 1 {
				if e := int8(trailing(m)); b.Open[e] < b.Open[c] {
					t.Fatalf("ply %d: candidate %d has %d empty neighbours, %d has %d", b.Ply, c, b.Open[c], e, b.Open[e])
				}
			}
		}
	}
}

func TestHandBotOpensInACorner(t *testing.T) {
	b := NewBoard()
	for _, c := range mustHand(t, "hand").Candidates(&b) {
		if deg[c] != 2 {
			t.Fatalf("opening candidate %d is not a corner", c)
		}
	}
}

// With p1=open+hole, P1 plays a cell with the fewest empty neighbours, and
// among those one of its worst holes; with p2=hole+open, P2 plays one of its
// worst holes, and among those a quietest.
func TestHandBotKeyOrder(t *testing.T) {
	rng := rand.New(rand.NewSource(5))
	h := mustHand(t, "hand:p1=open+hole,p2=hole+open")
	for i := 0; i < 500; i++ {
		b := randomBoard(rng, 1+rng.Intn(16))
		s := int(b.Mover())
		for _, c := range h.Candidates(&b) {
			for m := b.Empty; m != 0; m &= m - 1 {
				e := int8(trailing(m))
				co, eo := int(b.Open[c]), int(b.Open[e])
				ch, eh := s*holeScore(&b, c), s*holeScore(&b, e)
				var worse bool
				if s > 0 {
					worse = eo < co || (eo == co && eh < ch)
				} else {
					worse = eh < ch || (eh == ch && eo < co)
				}
				if worse {
					t.Fatalf("ply %d: candidate %d (open %d, hole %d) is beaten by %d (open %d, hole %d)",
						b.Ply, c, co, ch, e, eo, eh)
				}
			}
		}
	}
}

func TestHandBotTailIsExact(t *testing.T) {
	rng := rand.New(rand.NewSource(6))
	h := mustHand(t, "hand:tail=4")
	for i := 0; i < 100; i++ {
		b := randomBoard(rng, 17+rng.Intn(3))
		v := Value(&b)
		c := h.Choose(&b)
		b.Play(c)
		if got := Value(&b); got != v {
			t.Fatalf("ply %d: move %d changes the value from %d to %d", b.Ply-1, c, v, got)
		}
	}
}

// Reading among the top candidates never does worse than the first candidate
// and never leaves the candidate list.
func TestHandBotReadStaysInBeam(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	plain := mustHand(t, "hand:tail=4")
	read := mustHand(t, "hand:tail=4,read=6,beam=2")
	for i := 0; i < 200; i++ {
		b := randomBoard(rng, 15+rng.Intn(2))
		groups := plain.ranked(&b)
		allowed := map[int8]bool{}
		n := 0
		for _, g := range groups {
			if n >= 2 {
				break
			}
			for _, c := range g {
				allowed[c] = true
				n++
			}
		}
		s := int(b.Mover())
		worst := 1 << 30
		for _, c := range plain.Candidates(&b) {
			b.Play(c)
			if v := s * Value(&b); v < worst {
				worst = v
			}
			b.Undo()
		}
		for _, c := range read.Candidates(&b) {
			if !allowed[c] {
				t.Fatalf("read move %d is outside the top-2 groups", c)
			}
			b.Play(c)
			if v := s * Value(&b); v < worst {
				t.Fatalf("read move %d scores %d, below the plain rule's worst %d", c, v, worst)
			}
			b.Undo()
		}
	}
}

func TestFieldGuideBotPlaysLegalMoves(t *testing.T) {
	rng := rand.New(rand.NewSource(8))
	f := FieldGuideBot{Fire: 3, Seed: 2}
	for i := 0; i < 300; i++ {
		b := randomBoard(rng, rng.Intn(20))
		cs := f.Candidates(&b)
		if len(cs) == 0 {
			t.Fatalf("ply %d: no candidates", b.Ply)
		}
		for _, c := range cs {
			if b.Empty&(1<<c) == 0 {
				t.Fatalf("ply %d: candidate %d is occupied", b.Ply, c)
			}
		}
	}
	b := NewBoard()
	if c := f.Choose(&b); deg[c] != 2 {
		t.Fatalf("opening move %d is not a corner", c)
	}
}

// near is the distance to the closest piece, capped at 3.
func TestHandKeyNear(t *testing.T) {
	b := NewBoard()
	if v := handKeyValue(&b, 7, "near"); v != 3 {
		t.Fatalf("empty board: near = %d, want 3", v)
	}
	b.Play(0)
	for c, want := range map[int8]int{1: 1, 2: 1, 3: 2, 4: 2, 6: 3, 20: 3} {
		if v := handKeyValue(&b, c, "near"); v != want {
			t.Fatalf("cell %d: near = %d, want %d", c, v, want)
		}
	}
}
