package main

import (
	"encoding/json"
	"math/rand"
	"os"
	"testing"
)

func TestRuleBotOpensInACorner(t *testing.T) {
	r := defaultRuleBot()
	b := NewBoard()
	cands := r.Candidates(&b)
	if len(cands) != 3 {
		t.Fatalf("ply 0 expected 3 corners, got %v", cands)
	}
	for _, c := range cands {
		if deg[c] != 2 {
			t.Fatalf("opening candidate %d is not a corner", c)
		}
	}

	// After P1 plays +1 near corner 0 (cell 1), P2 at ply 1 should avoid corner 0
	// because -1 * (+1) = -1 < 0 within dist <= 2 of corner 0? Wait: P2 wants to
	// minimize s * Cell[i] where s = -1, so +1 near corner 0 gives score -1 (lowest!).
	b2 := NewBoard()
	b2.Play(1) // +1 at cell 1 (dist 1 from corner 0, dist 4 from 15 and 20)
	cands2 := r.Candidates(&b2)
	if len(cands2) != 1 || cands2[0] != 0 {
		t.Fatalf("ply 1 expected corner [0] near opponent +1, got %v", cands2)
	}
}

func TestRuleBotEndgameIsExact(t *testing.T) {
	rng := rand.New(rand.NewSource(42))
	r := defaultRuleBot()
	r.Tail = 8
	for i := 0; i < 150; i++ {
		b := randomBoard(rng, 13+rng.Intn(7)) // 2..8 empty cells
		want := Value(&b)
		for _, c := range r.Candidates(&b) {
			nb := b
			nb.Play(c)
			if got := Value(&nb); got != want {
				t.Fatalf("ply %d (move %d): Value changed %d -> %d", b.Ply, c, want, got)
			}
		}
	}
}

func TestRuleBotStepCostZeroDepth(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	r := defaultRuleBot()
	r.Depth1 = 0
	r.Depth2 = 0
	r.Tail = 4
	for i := 0; i < 150; i++ {
		b := randomBoard(rng, 4+rng.Intn(11)) // plies 4..14 (leaf st.n >= 6)
		st := newNumState(&b)
		s := int(b.Mover())
		c := r.Choose(&b)
		gotPot := s * st.play(c, r.A1, r.A2, r.WO, r.WN, r.WD).pot
		for m := b.Empty; m != 0; m &= m - 1 {
			e := int8(trailing(m))
			epot := s * st.play(e, r.A1, r.A2, r.WO, r.WN, r.WD).pot
			if epot > gotPot {
				t.Fatalf("ply %d: chose %d (pot %d) < %d (pot %d)", b.Ply, c, gotPot, e, epot)
			}
		}
	}
}

func TestParseRuleBot(t *testing.T) {
	s, ok := parseRuleBot("rule:c=2,d1=2,d2=1,a1=4,a2=3,wo=1,wn=2,wd=0,tail=9")
	if !ok {
		t.Fatal("failed to parse rule bot")
	}
	r := s.(RuleBot)
	if r.CornerMaxPly != 2 || r.Depth1 != 2 || r.Depth2 != 1 || r.A1 != 4 || r.A2 != 3 || r.WO != 1 || r.WN != 2 || r.WD != 0 || r.Tail != 9 {
		t.Fatalf("unexpected parsed RuleBot: %+v", r)
	}
	want := "rule:c=2,d1=2,d2=1,a1=4,a2=3,wo=1,wn=2,wd=0,tail=9"
	if s.Name() != want {
		t.Fatalf("Name() = %q, want %q", s.Name(), want)
	}
}

type goldenPosition struct {
	Moves      []int8 `json:"moves"`
	Ply        int    `json:"ply"`
	Candidates []int8 `json:"candidates"`
}

func TestDumpRuleBotGolden(t *testing.T) {
	rng := rand.New(rand.NewSource(1337))
	r := defaultRuleBot()
	var goldens []goldenPosition

	for ply := 0; ply <= 19; ply++ {
		for rep := 0; rep < 3; rep++ {
			b := NewBoard()
			var played []int8
			for int(b.Ply) < ply {
				ms := b.Moves(nil)
				m := ms[rng.Intn(len(ms))]
				b.Play(m)
				played = append(played, m)
			}
			cands := r.Candidates(&b)
			goldens = append(goldens, goldenPosition{
				Moves:      played,
				Ply:        ply,
				Candidates: cands,
			})
		}
	}

	data, err := json.MarshalIndent(goldens, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	path := "/tmp/rulebot_golden.json"
	if err := os.WriteFile(path, data, 0644); err != nil {
		t.Fatalf("failed to write %s: %v", path, err)
	}
}

