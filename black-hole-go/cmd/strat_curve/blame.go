package main

import (
	"encoding/json"
	"flag"
	"os"
	"runtime"
	"sync"
)

// brancher is a bot that can list its equally ranked moves and name the rule
// that produced them (RuleBot, FieldGuideBot, HandBot).
type brancher interface {
	Candidates(b *Board) []int8
	Branch(b *Board) string
}

// phaseBranch names the rule the phase bot uses at b.
func phaseBranch(p PhaseBot, b *Board) string {
	if Cells-int(b.Ply) <= p.Tail {
		return "exact"
	}
	if int(b.Ply) >= p.switchPly(b) {
		if b.Mover() > 0 && p.Expose != 0 {
			return "exposed-hole"
		}
		return "cheapest-hole"
	}
	for m := b.Empty; m != 0; m &= m - 1 {
		if deg[trailing(m)] == 2 {
			return "corner"
		}
	}
	s := b.Mover()
	for m := b.Empty; m != 0; m &= m - 1 {
		for _, x := range nbr[trailing(m)] {
			if b.Open[x] == 1 && b.Cell[x]*s > 0 {
				return "seal"
			}
		}
	}
	return "early-any"
}

// blame -a PHASE -b OPP -n N: the phase bot plays OPP from both seats and
// every phase-bot move is scored exactly: the points it loses against the
// best move, for the move played and averaged over its equally ranked
// candidates, tagged with the rule that chose it. One JSONL record per move.
func cmdBlame(args []string) {
	fs := flag.NewFlagSet("blame", flag.ExitOnError)
	an := fs.String("a", "phase", "phase bot (phase[:options])")
	bn := fs.String("b", "perfect", "opponent")
	n := fs.Int("n", 50, "games per seat")
	seed := fs.Int64("seed", 1, "base seed")
	fs.Parse(args)
	loadBook()
	a := strategyByName(*an)
	opp := strategyByName(*bn)
	enc := json.NewEncoder(os.Stdout)
	var mu sync.Mutex
	type job struct {
		i    int
		seat int8
	}
	jobs := make(chan job)
	var wg sync.WaitGroup
	for w := 0; w < runtime.NumCPU(); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				s := *seed*100000 + int64(j.i)*2 + int64(j.seat+1)/2
				sa, sb := withSeed(a, s), withSeed(opp, s^0x5bd1e995)
				bd := NewBoard()
				var recs []map[string]any
				for !bd.Over() {
					if bd.Mover() != j.seat {
						bd.Play(sb.Choose(&bd))
						continue
					}
					sg := int(j.seat)
					v := FastValue(&bd)
					var cs []int8
					var branch string
					switch bot := sa.(type) {
					case PhaseBot:
						cs = bot.candidates(&bd)
						branch = phaseBranch(bot, &bd)
					case brancher:
						cs = bot.Candidates(&bd)
						branch = bot.Branch(&bd)
					default:
						cs = []int8{sa.Choose(&bd)}
						branch = "choose"
					}
					ch := sa.Choose(&bd)
					var lossSum, chosenLoss int
					best := false
					for _, c := range cs {
						bd.Play(c)
						l := sg * (v - FastValue(&bd))
						bd.Undo()
						lossSum += l
						if l == 0 {
							best = true
						}
						if c == ch {
							chosenLoss = l
						}
					}
					recs = append(recs, map[string]any{"game": j.i, "seat": seatNum(j.seat), "ply": bd.Ply,
						"branch": branch, "ncand": len(cs), "loss": chosenLoss,
						"mean_loss": float64(lossSum) / float64(len(cs)), "any_opt": best, "move": ch,
						"hist": append([]int8(nil), bd.Hist[:bd.Ply]...)})
					bd.Play(ch)
				}
				mu.Lock()
				for _, r := range recs {
					r["final"] = int(j.seat) * int(bd.Score)
					enc.Encode(r)
				}
				mu.Unlock()
			}
		}()
	}
	for _, seat := range []int8{1, -1} {
		for i := 0; i < *n; i++ {
			jobs <- job{i, seat}
		}
	}
	close(jobs)
	wg.Wait()
}
