package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"math/rand"
	"os"
	"runtime"
	"sort"
	"sync"
	"time"
)

// match -a X -b Y [-n 100] [-seed 1] [-workers N] [-games out.jsonl] [-open K] [-seats 1,2]
//
// Plays n games with A as P1 against B, and n with A as P2. Seeded
// strategies (phase, random, perfect) get a fresh seed per game. Prints one
// JSON summary per seat; margins are from A's perspective.
//
// -open K plays the first K plies at random (seeded per game) before either
// strategy moves. Two rule bots are close to deterministic against each other
// (a few distinct games however many are played), so bot-vs-bot matches need
// this to mean anything. "vs_game_value" then compares against the value of
// the initial position, not of the random opening.
func cmdMatch(args []string) {
	fs := flag.NewFlagSet("match", flag.ExitOnError)
	an := fs.String("a", "phase", "strategy A")
	bn := fs.String("b", "perfect", "strategy B")
	n := fs.Int("n", 100, "games per seat")
	seed := fs.Int64("seed", 1, "base seed")
	workers := fs.Int("workers", runtime.NumCPU(), "parallel games")
	gamesOut := fs.String("games", "", "optional JSONL of every game")
	openPlies := fs.Int("open", 0, "random opening plies before the strategies take over")
	seats := fs.String("seats", "1,2", "seats A plays (1=P1, 2=P2)")
	fs.Parse(args)
	loadBook()
	a, b := strategyByName(*an), strategyByName(*bn)

	var gw *json.Encoder
	if *gamesOut != "" {
		f, err := os.Create(*gamesOut)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		defer f.Close()
		gw = json.NewEncoder(f)
	}
	enc := json.NewEncoder(os.Stdout)
	for _, sn := range parseInts(*seats) {
		seat := int8(1)
		if sn == 2 {
			seat = -1
		}
		start := time.Now()
		margins := make([]int, *n)
		var mu sync.Mutex
		var wg sync.WaitGroup
		jobs := make(chan int)
		for w := 0; w < *workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := range jobs {
					s := *seed*100000 + int64(i)*2 + int64(seat+1)/2
					sa, sb := withSeed(a, s), withSeed(b, s^0x5bd1e995)
					p1, p2 := sa, sb
					if seat < 0 {
						p1, p2 = sb, sa
					}
					bd := NewBoard()
					orng := rand.New(rand.NewSource(*seed*7919 + int64(i)))
					for k := 0; k < *openPlies; k++ {
						ms := bd.Moves(nil)
						bd.Play(ms[orng.Intn(len(ms))])
					}
					for !bd.Over() {
						if bd.Mover() > 0 {
							bd.Play(p1.Choose(&bd))
						} else {
							bd.Play(p2.Choose(&bd))
						}
					}
					m := int(seat) * int(bd.Score)
					mu.Lock()
					margins[i] = m
					if gw != nil {
						gw.Encode(map[string]any{"a": a.Name(), "b": b.Name(), "a_seat": seatNum(seat),
							"moves": bd.Hist[:], "margin_a": m})
					}
					mu.Unlock()
				}
			}()
		}
		for i := 0; i < *n; i++ {
			jobs <- i
		}
		close(jobs)
		wg.Wait()
		enc.Encode(summarize(a.Name(), b.Name(), seat, margins, time.Since(start)))
	}
}

func withSeed(s Strategy, seed int64) Strategy {
	if ss, ok := s.(Seeded); ok {
		return ss.WithSeed(seed)
	}
	return s
}

func seatNum(s int8) int {
	if s > 0 {
		return 1
	}
	return 2
}

func summarize(a, b string, seat int8, m []int, d time.Duration) map[string]any {
	sort.Ints(m)
	w, dr, l, sum := 0, 0, 0, 0
	for _, x := range m {
		sum += x
		switch {
		case x > 0:
			w++
		case x < 0:
			l++
		default:
			dr++
		}
	}
	mean := float64(sum) / float64(len(m))
	ss := 0.0
	for _, x := range m {
		ss += (float64(x) - mean) * (float64(x) - mean)
	}
	se := 0.0
	if len(m) > 1 {
		se = math.Sqrt(ss/float64(len(m)-1)) / math.Sqrt(float64(len(m)))
	}
	// The game value is +1 for P1, so perfect play scores +1 as P1 and -1 as P2.
	return map[string]any{
		"a": a, "b": b, "a_seat": seatNum(seat), "games": len(m),
		"win": w, "draw": dr, "loss": l,
		"p10": m[len(m)/10], "median": m[len(m)/2], "p90": m[len(m)*9/10],
		"mean_margin_a": fmt.Sprintf("%.2f", mean),
		"se":            fmt.Sprintf("%.2f", se),
		"vs_game_value": fmt.Sprintf("%.2f", mean-float64(seat)),
		"sec":           fmt.Sprintf("%.0f", d.Seconds()),
	}
}
