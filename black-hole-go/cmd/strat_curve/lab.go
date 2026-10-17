package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"
)

type labeledPos struct {
	Ply   int                        `json:"ply"`
	Score int                        `json:"score"`
	Cells [Cells]int8                `json:"cells"`
	Moves []struct{ Move, Score int } `json:"moves"`
	Hist  []int8                     `json:"hist,omitempty"`
}

// cmdLabelBlame reads a blame JSONL file (with "hist") and writes full
// child-valued records for every position.
func cmdLabelBlame(args []string) {
	fs := flag.NewFlagSet("labelblame", flag.ExitOnError)
	inPath := fs.String("in", "", "input blame jsonl")
	outPath := fs.String("out", "", "output labeled jsonl")
	fs.Parse(args)
	loadBook()

	f, err := os.Open(*inPath)
	if err != nil {
		panic(err)
	}
	defer f.Close()

	var hists [][]int8
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		var r struct {
			Hist []int8 `json:"hist"`
		}
		if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
			panic(err)
		}
		hists = append(hists, r.Hist)
	}

	out := make([]labeledPos, len(hists))
	jobs := make(chan int, len(hists))
	var wg sync.WaitGroup
	t0 := time.Now()
	for w := 0; w < runtime.NumCPU(); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				b := NewBoard()
				for _, m := range hists[i] {
					b.Play(m)
				}
				cv := childValues(&b)
				s := int(b.Mover())
				best := -Inf
				var ms []struct{ Move, Score int }
				for c, v := range cv {
					if v == Inf {
						continue
					}
					ms = append(ms, struct{ Move, Score int }{c, int(v)})
					if s*int(v) > best {
						best = s * int(v)
					}
				}
				out[i] = labeledPos{
					Ply:   int(b.Ply),
					Score: s * best,
					Cells: b.Cell,
					Moves: ms,
					Hist:  hists[i],
				}
			}
		}()
	}
	for i := range hists {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	fmt.Fprintf(os.Stderr, "labeled %d positions in %.1fs\n", len(hists), time.Since(t0).Seconds())

	of, err := os.Create(*outPath)
	if err != nil {
		panic(err)
	}
	defer of.Close()
	enc := json.NewEncoder(of)
	for i := range out {
		enc.Encode(&out[i])
	}
}

func cmdEvalSet(args []string) {
	fs := flag.NewFlagSet("evalset", flag.ExitOnError)
	stratName := fs.String("a", "rule", "strategy")
	paths := fs.String("in", "/Users/brigham/.gemini/antigravity-cli/brain/ee3996e3-7221-4dcb-b912-bb14978c88a3/scratch/onpolicy_rule_v2_50.jsonl", "comma-separated labeled jsonl files")
	fs.Parse(args)

	seen := map[[Cells]int8]bool{}
	var ds []labeledPos
	for _, p := range strings.Split(*paths, ",") {
		f, err := os.Open(p)
		if err != nil {
			panic(err)
		}
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			var r labeledPos
			if err := json.Unmarshal(sc.Bytes(), &r); err == nil && len(r.Moves) > 0 {
				if !seen[r.Cells] {
					seen[r.Cells] = true
					ds = append(ds, r)
				}
			}
		}
		f.Close()
	}

	strat := strategyByName(*stratName)
	rb, isRule := strat.(RuleBot)
	pb, isPhase := strat.(PhaseBot)

	var p1Loss, p2Loss [Plies]float64
	var p1Cnt, p2Cnt [Plies]int
	t0 := time.Now()
	for i := range ds {
		pos := &ds[i]
		b := NewBoard()
		for _, m := range lineFromCells(pos.Cells[:]) {
			b.Play(m)
		}
		var cands []int8
		if isRule {
			cands = rb.Candidates(&b)
		} else if isPhase {
			cands = pb.candidates(&b)
		} else {
			cands = []int8{strat.Choose(&b)}
		}
		s := 1
		if pos.Ply&1 == 1 {
			s = -1
		}
		best := -Inf
		mvScore := [Cells]int{}
		for _, m := range pos.Moves {
			mvScore[m.Move] = m.Score
			if s*m.Score > best {
				best = s * m.Score
			}
		}
		lossSum := 0
		for _, c := range cands {
			lossSum += best - s*mvScore[c]
		}
		ml := float64(lossSum) / float64(len(cands))
		if s > 0 {
			p1Loss[pos.Ply] += ml
			p1Cnt[pos.Ply]++
		} else {
			p2Loss[pos.Ply] += ml
			p2Cnt[pos.Ply]++
		}
	}
	tot1, tot2 := 0.0, 0.0
	for p := 0; p < Plies; p += 2 {
		if p1Cnt[p] > 0 {
			tot1 += p1Loss[p] / float64(p1Cnt[p])
		}
	}
	for p := 1; p < Plies; p += 2 {
		if p2Cnt[p] > 0 {
			tot2 += p2Loss[p] / float64(p2Cnt[p])
		}
	}
	fmt.Printf("%-52s | P1_loss=%.3f  P2_loss=%.3f  sum=%.3f  (%.0fms, n=%d)\n",
		strat.Name(), tot1, tot2, tot1+tot2, time.Since(t0).Seconds()*1000, len(ds))
	fmt.Printf("  P1 by ply:")
	for p := 0; p < Plies; p += 2 {
		if p1Cnt[p] > 0 {
			fmt.Printf(" p%d=%.3f", p, p1Loss[p]/float64(p1Cnt[p]))
		}
	}
	fmt.Printf("\n  P2 by ply:")
	for p := 1; p < Plies; p += 2 {
		if p2Cnt[p] > 0 {
			fmt.Printf(" p%d=%.3f", p, p2Loss[p]/float64(p2Cnt[p]))
		}
	}
	fmt.Println()
}

func cmdSweep(args []string) {
	fs := flag.NewFlagSet("sweep", flag.ExitOnError)
	paths := fs.String("in", "/Users/brigham/.gemini/antigravity-cli/brain/ee3996e3-7221-4dcb-b912-bb14978c88a3/scratch/onpolicy_phase_50.jsonl,/Users/brigham/.gemini/antigravity-cli/brain/ee3996e3-7221-4dcb-b912-bb14978c88a3/scratch/onpolicy_rule_50.jsonl,/Users/brigham/.gemini/antigravity-cli/brain/ee3996e3-7221-4dcb-b912-bb14978c88a3/scratch/onpolicy_rule_v2_50.jsonl", "comma-separated labeled jsonl files")
	maxPly := fs.Int("maxply", 10, "max ply to include in sweep")
	fs.Parse(args)

	seen := map[[Cells]int8]bool{}
	var ds []labeledPos
	for _, p := range strings.Split(*paths, ",") {
		f, err := os.Open(p)
		if err != nil {
			panic(err)
		}
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			var r labeledPos
			if err := json.Unmarshal(sc.Bytes(), &r); err == nil && len(r.Moves) > 0 && r.Ply >= 3 && r.Ply <= *maxPly {
				if !seen[r.Cells] {
					seen[r.Cells] = true
					ds = append(ds, r)
				}
			}
		}
		f.Close()
	}
	fmt.Printf("Sweeping on %d unique positions (plies 3..%d)\n", len(ds), *maxPly)

	evalBot := func(rb RuleBot) (float64, float64) {
		var p1Loss, p2Loss [Plies]float64
		var p1Cnt, p2Cnt [Plies]int
		for i := range ds {
			pos := &ds[i]
			b := NewBoard()
			for _, m := range lineFromCells(pos.Cells[:]) {
				b.Play(m)
			}
			cands := rb.Candidates(&b)
			s := 1
			if pos.Ply&1 == 1 {
				s = -1
			}
			best := -Inf
			mvScore := [Cells]int{}
			for _, m := range pos.Moves {
				mvScore[m.Move] = m.Score
				if s*m.Score > best {
					best = s * m.Score
				}
			}
			lossSum := 0
			for _, c := range cands {
				lossSum += best - s*mvScore[c]
			}
			ml := float64(lossSum) / float64(len(cands))
			if s > 0 {
				p1Loss[pos.Ply] += ml
				p1Cnt[pos.Ply]++
			} else {
				p2Loss[pos.Ply] += ml
				p2Cnt[pos.Ply]++
			}
		}
		tot1, tot2 := 0.0, 0.0
		for p := 4; p <= *maxPly; p += 2 {
			if p1Cnt[p] > 0 {
				tot1 += p1Loss[p] / float64(p1Cnt[p])
			}
		}
		for p := 3; p <= *maxPly; p += 2 {
			if p2Cnt[p] > 0 {
				tot2 += p2Loss[p] / float64(p2Cnt[p])
			}
		}
		return tot1, tot2
	}

	var configs []RuleBot
	for _, d1 := range []int{1, 2} {
		for _, d2 := range []int{1, 2} {
			for _, a1 := range []int{2, 3, 4} {
				for _, a2 := range []int{1, 2, 3, 4} {
					for _, wo := range []int{-2, 0, 2} {
						for _, wn := range []int{-1, 0, 1, 2} {
							for _, wd := range []int{-1, 0, 1} {
								rb := defaultRuleBot()
								rb.Tail = 5
								rb.Depth1 = d1
								rb.Depth2 = d2
								rb.A1 = a1
								rb.A2 = a2
								rb.WO = wo
								rb.WN = wn
								rb.WD = wd
								configs = append(configs, rb)
							}
						}
					}
				}
			}
		}
	}

	type res struct {
		rb       RuleBot
		l1, l2   float64
	}
	results := make([]res, len(configs))
	jobs := make(chan int, len(configs))
	var wg sync.WaitGroup
	for w := 0; w < runtime.NumCPU(); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				l1, l2 := evalBot(configs[idx])
				results[idx] = res{configs[idx], l1, l2}
			}
		}()
	}
	for i := range configs {
		jobs <- i
	}
	close(jobs)
	wg.Wait()

	best1, best2, bestSum := results[0], results[0], results[0]
	for _, r := range results {
		if r.l1 < best1.l1 {
			best1 = r
		}
		if r.l2 < best2.l2 {
			best2 = r
		}
		if r.l1+r.l2 < bestSum.l1+bestSum.l2 {
			bestSum = r
		}
	}
	fmt.Printf("Best P1  (plies 4..%d): %-55s P1=%.3f P2=%.3f sum=%.3f\n", *maxPly, best1.rb.Name(), best1.l1, best1.l2, best1.l1+best1.l2)
	fmt.Printf("Best P2  (plies 3..%d): %-55s P1=%.3f P2=%.3f sum=%.3f\n", *maxPly, best2.rb.Name(), best2.l1, best2.l2, best2.l1+best2.l2)
	fmt.Printf("Best Sum (plies 3..%d): %-55s P1=%.3f P2=%.3f sum=%.3f\n", *maxPly, bestSum.rb.Name(), bestSum.l1, bestSum.l2, bestSum.l1+bestSum.l2)
}
