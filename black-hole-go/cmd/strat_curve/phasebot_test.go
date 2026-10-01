package main

import (
	"math/rand"
	"testing"
)

func randomBoard(rng *rand.Rand, ply int) Board {
	b := NewBoard()
	for int(b.Ply) < ply {
		ms := b.Moves(nil)
		b.Play(ms[rng.Intn(len(ms))])
	}
	return b
}

func TestPhaseBotOpensInACorner(t *testing.T) {
	b := NewBoard()
	if c := (PhaseBot{Switch: 11, Tail: 4}).Choose(&b); deg[c] != 2 {
		t.Fatalf("opening move %d is not a corner", c)
	}
}

func TestPhaseBotMidgameFillsCheapestHole(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	p := PhaseBot{Switch: 11, Tail: 4, Seed: 3}
	for i := 0; i < 200; i++ {
		b := randomBoard(rng, 11+rng.Intn(6))
		c := p.Choose(&b)
		s := int(b.Mover())
		for m := b.Empty; m != 0; m &= m - 1 {
			if e := int8(trailing(m)); s*holeScore(&b, e) < s*holeScore(&b, c) {
				t.Fatalf("ply %d: played %d (hole score %d) but %d scores %d for the opponent",
					b.Ply, c, holeScore(&b, c), e, holeScore(&b, e))
			}
		}
	}
}

func TestPhaseBotEndgameIsExact(t *testing.T) {
	rng := rand.New(rand.NewSource(2))
	p := PhaseBot{Switch: 11, Tail: 4, Seed: 5}
	for i := 0; i < 200; i++ {
		b := randomBoard(rng, 17+rng.Intn(3))
		v := Value(&b)
		b.Play(p.Choose(&b))
		if got := Value(&b); got != v {
			t.Fatalf("ply %d: move changes value %d -> %d", b.Ply-1, v, got)
		}
	}
}

func TestParsePhaseBot(t *testing.T) {
	s, ok := parsePhaseBot("phase:switch=9,tail=6,book=1")
	if !ok {
		t.Fatal("not parsed")
	}
	if p := s.(PhaseBot); p.Switch != 9 || p.Tail != 6 || !p.Book {
		t.Fatalf("got %+v", p)
	}
	if s.Name() != "phase:switch=9,tail=6,book=1" {
		t.Fatalf("name %q", s.Name())
	}
}
