package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"sync"
)

func run(cmd string, args []string) {
	switch cmd {
	case "check":
		cmdCheck(args)
	case "rulescan":
		cmdRuleScan(args)
	case "rulesearch":
		cmdRuleSearch(args)
	case "fillgap":
		cmdFillGap()
	case "games":
		cmdGames(args)
	default:
		if !runMore(cmd, args) {
			fmt.Fprintln(os.Stderr, "unknown command", cmd)
			os.Exit(2)
		}
	}
}

// childValues returns exact values of all legal moves (Inf for illegal).
func childValues(b *Board) [Cells]int8 {
	if b.Ply <= 5 {
		if v, ok := BookChildValues(b); ok {
			return v
		}
	}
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

// check: solve random ply-6 positions and compare with the book.
func cmdCheck(args []string) {
	fs := flag.NewFlagSet("check", flag.ExitOnError)
	n := fs.Int("n", 20, "positions")
	ply := fs.Int("ply", 6, "ply of positions to check (<=6)")
	fs.Parse(args)
	loadBook()
	rng := rand.New(rand.NewSource(1))
	bad := 0
	for i := 0; i < *n; i++ {
		b := NewBoard()
		for int(b.Ply) < *ply {
			ms := b.Moves(nil)
			b.Play(ms[rng.Intn(len(ms))])
		}
		bv := FastValue(&b)
		sv := Value(&b)
		fmt.Printf("%v book=%d solve=%d\n", b.Hist[:b.Ply], bv, sv)
		if bv != sv {
			bad++
		}
	}
	fmt.Println("mismatches:", bad)
}

type gameRec struct {
	Moves  []int8    `json:"moves"`
	Values []int     `json:"values"` // value before each ply (and final)
	Child  [][]int8  `json:"child"`  // child values per ply (Inf=illegal)
}

// games: random perfect-play games (uniform among optimal moves).
func cmdGames(args []string) {
	fs := flag.NewFlagSet("games", flag.ExitOnError)
	n := fs.Int("n", 50, "games")
	seed := fs.Int64("seed", 1, "seed")
	fs.Parse(args)
	loadBook()
	var mu sync.Mutex
	enc := json.NewEncoder(os.Stdout)
	jobs := make(chan int64)
	var wg sync.WaitGroup
	for w := 0; w < 10; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for s := range jobs {
				rng := rand.New(rand.NewSource(s))
				b := NewBoard()
				var g gameRec
				for !b.Over() {
					cv := childValues(&b)
					best := Inf
					if b.Mover() > 0 {
						best = -Inf
					}
					for _, v := range cv {
						if v == Inf {
							continue
						}
						if (b.Mover() > 0 && int(v) > best) || (b.Mover() < 0 && int(v) < best) {
							best = int(v)
						}
					}
					var opt []int8
					for c, v := range cv {
						if v != Inf && int(v) == best {
							opt = append(opt, int8(c))
						}
					}
					g.Values = append(g.Values, best)
					g.Child = append(g.Child, append([]int8(nil), cv[:]...))
					m := opt[rng.Intn(len(opt))]
					g.Moves = append(g.Moves, m)
					b.Play(m)
				}
				g.Values = append(g.Values, int(b.Score))
				mu.Lock()
				enc.Encode(g)
				mu.Unlock()
			}
		}()
	}
	for i := 0; i < *n; i++ {
		jobs <- *seed*1000 + int64(i)
	}
	close(jobs)
	wg.Wait()
}
