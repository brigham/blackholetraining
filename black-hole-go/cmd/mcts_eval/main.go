// Command mcts_eval measures the MCTS+solver prototype's OPENING quality against
// the exact opening book (ground truth). For a sample of book-covered positions
// it asks the search for a move and compares it to the book:
//
//   - optimal-rate : fraction of positions where the move is exactly optimal
//     (zero margin regret vs. the book).
//   - flip-rate    : fraction where the move WORSENS the game-theoretic outcome
//     (turns a win into a draw/loss, or a draw into a loss). This
//     is the metric that actually matters -- a nonzero flip-rate
//     in the opening means the search blunders where a book would
//     not.
//   - mean regret  : average margin lost vs. perfect play (mover perspective).
//
// A random-move baseline is reported alongside for context. Everything is
// P1-positive internally and converted to the mover's perspective per position.
package main

import (
	"flag"
	"fmt"
	"math/rand"
	"sort"
	"strconv"
	"strings"
	"time"

	bh "github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func splitCSV(s string) []string {
	var out []string
	for _, tok := range strings.Split(s, ",") {
		if tok = strings.TrimSpace(tok); tok != "" {
			out = append(out, tok)
		}
	}
	return out
}

func mustAtoi(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		panic(err)
	}
	return n
}

func main() {
	bookPath := flag.String("book", "../opening-book/book_v3.jsonl", "opening book jsonl")
	budgetsCSV := flag.String("budgets", "200,1000,5000", "MCTS simulation budgets to test")
	k := flag.Int("k", 12, "solve exactly once empties <= k")
	c := flag.Float64("c", 1.4, "UCT exploration constant")
	scale := flag.Float64("scale", 10, "value normalization for margin mode")
	winloss := flag.Bool("winloss", false, "optimize win/loss instead of margin")
	solveRollout := flag.Bool("solverollout", false, "solve at frontier during rollouts")
	useNet := flag.Bool("net", false, "net-guided PUCT (embedded aznet.bhn) instead of rollouts")
	netWeights := flag.String("weights", "", "with -net: load net from this .bhn (default: embedded)")
	maxMillis := flag.Int("maxmillis", 0, "wall-clock cap per move in ms (0 = none)")
	maxPly := flag.Int("maxply", 5, "sample positions at plies 0..maxply")
	games := flag.Int("games", 400, "random games used to sample positions")
	maxPositions := flag.Int("positions", 300, "cap on distinct sampled positions")
	seed := flag.Int64("seed", 12345, "rng seed")
	flag.Parse()

	var budgets []int
	for _, tok := range splitCSV(*budgetsCSV) {
		budgets = append(budgets, mustAtoi(tok))
	}

	fmt.Printf("Loading book %s ...\n", *bookPath)
	t0 := time.Now()
	book, err := bh.LoadOpeningBook(*bookPath, *winloss)
	if err != nil {
		fmt.Printf("load book: %v\n", err)
		return
	}
	fmt.Printf("  %d entries in %s\n", book.Len(), time.Since(t0).Round(time.Millisecond))

	var net *bh.AZNet
	label := "mcts"
	if *useNet {
		if *netWeights == "" {
			net = bh.DefaultNet()
		} else if n, err := bh.LoadNetFile(*netWeights); err != nil {
			fmt.Printf("load weights %s: %v\n", *netWeights, err)
			return
		} else {
			net = n
		}
		if net == nil {
			fmt.Println("net requested but net is nil (non-6-row build or missing weights)")
			return
		}
		label = "netmcts"
	}

	samples := samplePositions(*games, *maxPly, *maxPositions, *seed)
	fmt.Printf("Sampled %d distinct positions (plies 0..%d)\n\n", len(samples), *maxPly)

	// Random-move baseline.
	rng := rand.New(rand.NewSource(*seed))
	baseline := newAgg()
	perPlyBase := map[int]*agg{}
	for _, s := range samples {
		b := replay(s)
		entry, ok := book.Lookup(b)
		if !ok {
			continue
		}
		empties := b.EmptyIndices()
		mv := empties[rng.Intn(len(empties))]
		record(baseline, perPlyByPly(perPlyBase, s.ply), b, entry, mv, 0)
	}
	fmt.Printf("%-14s %6s %9s %9s %9s %9s\n", "strategy", "n", "optimal%", "flip%", "regret", "ms/move")
	printRow("random", baseline)

	// MCTS at each budget.
	for _, budget := range budgets {
		a := newAgg()
		perPly := map[int]*agg{}
		var n int64
		for i, s := range samples {
			b := replay(s)
			entry, ok := book.Lookup(b)
			if !ok {
				continue
			}
			cfg := bh.MCTSConfig{
				Simulations:  budget,
				MaxMillis:    *maxMillis,
				K:            *k,
				Exploration:  *c,
				UseWinLoss:   *winloss,
				ValueScale:   *scale,
				SolveRollout: *solveRollout,
				Net:          net,
				Rng:          rand.New(rand.NewSource(*seed + int64(i))),
			}
			st := time.Now()
			res := bh.MCTSSearch(b, cfg)
			ms := float64(time.Since(st).Microseconds()) / 1000.0
			record(a, perPlyByPly(perPly, s.ply), b, entry, res.Move, ms)
			n++
		}
		printRow(fmt.Sprintf("%s/%d", label, budget), a)
		// Per-ply breakdown for the largest budget only.
		if budget == budgets[len(budgets)-1] {
			fmt.Println("  by ply:")
			var plies []int
			for p := range perPly {
				plies = append(plies, p)
			}
			sort.Ints(plies)
			for _, p := range plies {
				printRow(fmt.Sprintf("  ply %d", p), perPly[p])
			}
		}
	}
}

type sample struct {
	line []int8
	ply  int
}

func samplePositions(games, maxPly, cap int, seed int64) []sample {
	rng := rand.New(rand.NewSource(seed))
	seen := map[uint64]bool{}
	var out []sample
	for g := 0; g < games && len(out) < cap; g++ {
		b := bh.NewMutableBoard()
		var line []int8
		for ply := 0; ply <= maxPly; ply++ {
			h := b.CanonicalHash()
			if !seen[h] {
				seen[h] = true
				out = append(out, sample{append([]int8(nil), line...), ply})
				if len(out) >= cap {
					break
				}
			}
			if b.IsGameOver() {
				break
			}
			empties := b.EmptyIndices()
			m := empties[rng.Intn(len(empties))]
			b.Play(m)
			line = append(line, m)
		}
	}
	return out
}

func replay(s sample) *bh.MutableBoard {
	b := bh.NewMutableBoard()
	for _, m := range s.line {
		b.Play(m)
	}
	return b
}

type agg struct {
	n         int
	optimal   int
	flips     int
	unknown   int
	sumRegret float64
	sumMs     float64
}

func newAgg() *agg { return &agg{} }

func perPlyByPly(m map[int]*agg, ply int) *agg {
	a := m[ply]
	if a == nil {
		a = newAgg()
		m[ply] = a
	}
	return a
}

func sign(x int) int {
	switch {
	case x > 0:
		return 1
	case x < 0:
		return -1
	default:
		return 0
	}
}

// record scores one move against the book, updating one or two aggregators.
func record(a, byPly *agg, b *bh.MutableBoard, entry bh.BookEntry, mv int8, ms float64) {
	scoreOf := map[int8]int{}
	for _, m := range entry.Moves {
		scoreOf[m.Move] = m.Score
	}
	persp := 1
	if b.NextMove() < 0 {
		persp = -1
	}
	optPersp := persp * entry.Score
	s, ok := scoreOf[mv]
	for _, ptr := range []*agg{a, byPly} {
		ptr.n++
		ptr.sumMs += ms
		if !ok {
			ptr.unknown++
			continue
		}
		perspChosen := persp * s
		regret := optPersp - perspChosen
		if regret < 0 {
			regret = 0 // guard against any book inconsistency
		}
		ptr.sumRegret += float64(regret)
		if regret == 0 {
			ptr.optimal++
		}
		if sign(perspChosen) < sign(optPersp) {
			ptr.flips++
		}
	}
}

func printRow(name string, a *agg) {
	if a.n == 0 {
		fmt.Printf("%-14s %6d\n", name, 0)
		return
	}
	pct := func(x int) float64 { return 100 * float64(x) / float64(a.n) }
	fmt.Printf("%-14s %6d %8.1f%% %8.1f%% %9.3f %9.2f\n",
		name, a.n, pct(a.optimal), pct(a.flips), a.sumRegret/float64(a.n), a.sumMs/float64(a.n))
}
