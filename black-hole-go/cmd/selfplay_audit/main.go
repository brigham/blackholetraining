// Command selfplay_audit answers "does net-MCTS self-play reproduce the
// game-theoretic result?" The 6-row game is a P1 win by exactly 1 (book root
// score=1, and all 21 opening moves score 1), so a self-play game that ends on
// any other margin contains a mistake -- and the direction says whose:
//
//	final > +1  => P2 blundered somewhere
//	final < +1  => P1 blundered somewhere
//
// Games are played greedily (no Dirichlet noise, no temperature sampling) with
// the same selection rule the app uses, so this is best-effort play, not
// training data. Diversity comes from forcing the FIRST move to each of the 21
// cells: every one of those is exactly optimal per the book, so it cannot itself
// introduce an error.
//
// With -attribute, each move is scored against exact ground truth (opening book
// for plies 0-5, exact solver for plies >= 6) so the margin loss is attributed
// to a specific ply and player.
package main

import (
	"flag"
	"fmt"
	"math"
	"math/rand"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	bh "github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type blunder struct {
	ply    int
	player int // +1 = P1, -1 = P2
	regret int
	move   int8
	best   int8
}

type gameResult struct {
	prefix   []int8
	final    int
	line     []int8
	blunders []blunder
	elapsed  time.Duration
}

func main() {
	sims := flag.Int("sims", 2000, "MCTS simulations per move")
	k := flag.Int("k", 12, "solve exactly once empties <= k")
	c := flag.Float64("c", 1.6, "PUCT exploration constant")
	maxMillis := flag.Int("maxmillis", 5000, "wall-clock cap per move in ms (0 = uncapped)")
	weights := flag.String("weights", "", "load net from this .bhn file (default: embedded)")
	simsSweepCSV := flag.String("simssweep", "", "comma-separated sim budgets to sweep (overrides -sims); same prefixes each level")
	seed := flag.Int64("seed", 7, "rng seed (prefix subsampling + per-game search rng)")
	workers := flag.Int("workers", 4, "parallel game workers")
	prefixPlies := flag.Int("prefixplies", 1, "enumerate all book-OPTIMAL opening lines this many plies deep; one game per distinct (canonical) prefix")
	maxGames := flag.Int("games", 0, "cap on number of prefixes actually played (0 = all); subsampled deterministically")
	attribute := flag.Bool("attribute", false, "score every move against exact truth (book + solver); slow")
	bookPlies := flag.Int("bookplies", 0, "play the book's best move for plies < this (the app does this through ply 5)")
	bookPath := flag.String("book", "../opening-book/book_v3.jsonl", "opening book jsonl (for -attribute)")
	solveFromPly := flag.Int("solvefromply", 6, "with -attribute: use the exact solver at plies >= this")
	flag.Parse()

	net := bh.DefaultNet()
	if *weights != "" {
		n, err := bh.LoadNetFile(*weights)
		if err != nil {
			fmt.Printf("load weights %s: %v\n", *weights, err)
			os.Exit(1)
		}
		net = n
	}
	if net == nil {
		fmt.Println("no net (non-6-row build or missing weights)")
		os.Exit(1)
	}

	var book *bh.OpeningBook
	{
		fmt.Printf("Loading book %s ...\n", *bookPath)
		t0 := time.Now()
		b, err := bh.LoadOpeningBook(*bookPath, false)
		if err != nil {
			fmt.Printf("load book: %v\n", err)
			os.Exit(1)
		}
		book = b
		fmt.Printf("  %d entries in %s\n", book.Len(), time.Since(t0).Round(time.Millisecond))
	}

	prefixes := optimalPrefixes(book, *prefixPlies)
	fmt.Printf("Distinct canonical book-optimal prefixes at depth %d: %d\n", *prefixPlies, len(prefixes))
	if *maxGames > 0 && len(prefixes) > *maxGames {
		rng := rand.New(rand.NewSource(*seed))
		rng.Shuffle(len(prefixes), func(i, j int) { prefixes[i], prefixes[j] = prefixes[j], prefixes[i] })
		prefixes = prefixes[:*maxGames]
		sort.Slice(prefixes, func(i, j int) bool { return lineLess(prefixes[i], prefixes[j]) })
	}

	var budgets []int
	if *simsSweepCSV != "" {
		for _, tok := range strings.Split(*simsSweepCSV, ",") {
			if tok = strings.TrimSpace(tok); tok != "" {
				n, err := strconv.Atoi(tok)
				if err != nil {
					fmt.Printf("bad -simssweep value %q: %v\n", tok, err)
					os.Exit(1)
				}
				budgets = append(budgets, n)
			}
		}
	} else {
		budgets = []int{*sims}
	}

	fmt.Printf("net-MCTS self-play: k=%d maxmillis=%d c=%.1f bookplies=%d, %d games x sims %v\n",
		*k, *maxMillis, *c, *bookPlies, len(prefixes), budgets)
	if *maxMillis > 0 {
		fmt.Printf("WARNING: -maxmillis > 0 makes results load-dependent and NOT reproducible.\n")
	}
	fmt.Println()

	byBudget := map[int][]gameResult{}
	for _, budget := range budgets {
		t0 := time.Now()
		results := runLevel(prefixes, budget, *k, *maxMillis, *c, net, book, *seed, *workers, *attribute, *solveFromPly, *bookPlies)
		byBudget[budget] = results
		reportLevel(budget, results, *attribute, time.Since(t0))
	}

	if len(budgets) > 1 {
		fmt.Printf("\nsummary (same %d prefixes at every level):\n", len(prefixes))
		fmt.Printf("%8s %6s %10s %22s %14s\n", "sims", "n", "exactly+1", "95% Wilson CI", "P1/P2 errors")
		for _, budget := range budgets {
			printSummaryRow(budget, byBudget[budget])
		}
	}
}

// runLevel plays every prefix out at one simulation budget.
func runLevel(prefixes [][]int8, sims, k, maxMillis int, c float64, net *bh.AZNet, book *bh.OpeningBook,
	seed int64, workers int, attribute bool, solveFromPly, bookPlies int) []gameResult {

	jobs := make(chan int)
	out := make(chan gameResult, len(prefixes))
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				cfg := bh.MCTSConfig{Simulations: sims, MaxMillis: maxMillis, K: k,
					Exploration: c, Net: net, Rng: rand.New(rand.NewSource(seed + int64(idx)))}
				out <- playGame(prefixes[idx], cfg, book, attribute, solveFromPly, bookPlies)
			}
		}()
	}
	go func() {
		for i := range prefixes {
			jobs <- i
		}
		close(jobs)
	}()
	go func() { wg.Wait(); close(out) }()

	var results []gameResult
	for r := range out {
		results = append(results, r)
	}
	sort.Slice(results, func(i, j int) bool { return lineLess(results[i].prefix, results[j].prefix) })
	return results
}

func reportLevel(sims int, results []gameResult, attribute bool, elapsed time.Duration) {
	fmt.Printf("=== sims=%d (%s) ===\n", sims, elapsed.Round(time.Second))

	dist := map[int]int{}
	var p1Wins, exact int
	for _, r := range results {
		dist[r.final]++
		if r.final > 0 {
			p1Wins++
		}
		if r.final == 1 {
			exact++
		}
	}
	fmt.Printf("\nfinal margin distribution (perfect play = +1 in every game):\n")
	var keys []int
	for m := range dist {
		keys = append(keys, m)
	}
	sort.Ints(keys)
	for _, m := range keys {
		fmt.Printf("  %+3d : %d\n", m, dist[m])
	}
	n := len(results)
	lo, hi := wilson(exact, n)
	fmt.Printf("\nP1 wins %d/%d (%.0f%%); exactly +1 in %d/%d (%.0f%%, 95%% CI [%.0f%%, %.0f%%])\n",
		p1Wins, n, 100*float64(p1Wins)/float64(n), exact, n, 100*float64(exact)/float64(n), 100*lo, 100*hi)

	if attribute {
		fmt.Printf("\nper-move blunders vs exact truth:\n")
		var p1Reg, p2Reg, p1N, p2N int
		for _, r := range results {
			for _, b := range r.blunders {
				who := "P1"
				if b.player < 0 {
					who = "P2"
				}
				fmt.Printf("  prefix=%v ply=%2d %s played %2d (best %2d) lost %d\n",
					r.prefix, b.ply, who, b.move, b.best, b.regret)
				if b.player > 0 {
					p1Reg += b.regret
					p1N++
				} else {
					p2Reg += b.regret
					p2N++
				}
			}
		}
		fmt.Printf("  totals: P1 %d blunders / %d margin lost, P2 %d blunders / %d margin lost\n",
			p1N, p1Reg, p2N, p2Reg)
	}

	byPly := map[int][2]int{}
	for _, r := range results {
		for _, b := range r.blunders {
			e := byPly[b.ply]
			if b.player > 0 {
				e[0]++
			} else {
				e[1]++
			}
			byPly[b.ply] = e
		}
	}
	if len(byPly) > 0 {
		var plies []int
		for p := range byPly {
			plies = append(plies, p)
		}
		sort.Ints(plies)
		fmt.Printf("  by ply: ")
		for _, p := range plies {
			fmt.Printf("ply%d=%d(P1 %d/P2 %d) ", p, byPly[p][0]+byPly[p][1], byPly[p][0], byPly[p][1])
		}
		fmt.Println()
	}
	fmt.Println()
}

func printSummaryRow(sims int, results []gameResult) {
	n := len(results)
	var exact, p1N, p2N int
	for _, r := range results {
		if r.final == 1 {
			exact++
		}
		for _, b := range r.blunders {
			if b.player > 0 {
				p1N++
			} else {
				p2N++
			}
		}
	}
	lo, hi := wilson(exact, n)
	fmt.Printf("%8d %6d %9.0f%% %14s %20s\n", sims, n, 100*float64(exact)/float64(n),
		fmt.Sprintf("[%.0f%%, %.0f%%]", 100*lo, 100*hi), fmt.Sprintf("%d / %d", p1N, p2N))
}

// wilson returns the 95% Wilson score interval for k successes out of n.
func wilson(k, n int) (float64, float64) {
	if n == 0 {
		return 0, 0
	}
	const z = 1.959964
	p := float64(k) / float64(n)
	den := 1 + z*z/float64(n)
	centre := (p + z*z/(2*float64(n))) / den
	half := z * math.Sqrt(p*(1-p)/float64(n)+z*z/(4*float64(n)*float64(n))) / den
	lo, hi := centre-half, centre+half
	if lo < 0 {
		lo = 0
	}
	if hi > 1 {
		hi = 1
	}
	return lo, hi
}

func lineLess(a, b []int8) bool {
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] != b[i] {
			return a[i] < b[i]
		}
	}
	return len(a) < len(b)
}

// optimalPrefixes enumerates every opening line of `depth` plies in which BOTH
// players played a book-optimal move, deduped by canonical hash so board
// symmetries do not inflate the sample size. Because every move in a prefix is
// exactly optimal, the prefix itself cannot be the source of a margin error --
// any deviation from +1 downstream is the search's own doing.
func optimalPrefixes(book *bh.OpeningBook, depth int) [][]int8 {
	type node struct {
		board *bh.MutableBoard
		line  []int8
	}
	frontier := []node{{board: bh.NewMutableBoard()}}
	for d := 0; d < depth; d++ {
		seen := map[uint64]bool{}
		var next []node
		for _, nd := range frontier {
			entry, ok := book.Lookup(nd.board)
			if !ok {
				continue
			}
			for _, ms := range entry.Moves {
				if ms.Score != entry.Score {
					continue // not an optimal move: would inject an error
				}
				child := nd.board.Clone()
				child.Play(ms.Move)
				if h := child.CanonicalHash(); !seen[h] {
					seen[h] = true
					next = append(next, node{board: child, line: append(append([]int8(nil), nd.line...), ms.Move)})
				}
			}
		}
		frontier = next
	}
	out := make([][]int8, 0, len(frontier))
	for _, nd := range frontier {
		out = append(out, nd.line)
	}
	sort.Slice(out, func(i, j int) bool { return lineLess(out[i], out[j]) })
	return out
}

// playGame plays one greedy self-play game from the given forced (all-optimal) prefix.
func playGame(prefix []int8, cfg bh.MCTSConfig, book *bh.OpeningBook, attribute bool, solveFromPly, bookPlies int) gameResult {
	t0 := time.Now()
	b := bh.NewMutableBoard()
	res := gameResult{prefix: prefix}

	// exactValue returns the exact P1-positive value of the current position,
	// via book (cheap) or solver (expensive, only near/below the gap).
	exactValue := func() (int, int8, bool) {
		// Terminal: the score IS the exact value; GetBestMove has no move to
		// return here and would report a meaningless value.
		if b.IsGameOver() {
			return b.Score(), -1, true
		}
		if book != nil {
			if e, ok := book.Lookup(b); ok {
				return e.Score, e.BestMove, true
			}
		}
		if int(b.Filled()) >= solveFromPly {
			mv, v := bh.GetBestMove(b, false)
			return v, mv, true
		}
		return 0, -1, false
	}

	for !b.IsGameOver() {
		ply := int(b.Filled())
		var mv int8
		switch {
		case ply < len(prefix):
			mv = prefix[ply]
		case ply < bookPlies:
			// The shipped app answers these from the book, not from search.
			e, ok := book.Lookup(b)
			if !ok {
				mv = bh.MCTSSearch(b, cfg).Move
			} else {
				mv = e.BestMove
			}
		default:
			mv = bh.MCTSSearch(b, cfg).Move
		}
		if mv < 0 {
			break
		}

		if attribute {
			vBefore, best, okBefore := exactValue()
			persp := 1
			if b.NextMove() < 0 {
				persp = -1
			}
			b.Play(mv)
			vAfter, _, okAfter := exactValue()
			if okBefore && okAfter {
				regret := persp * (vBefore - vAfter)
				if regret > 0 {
					res.blunders = append(res.blunders,
						blunder{ply: ply, player: persp, regret: regret, move: mv, best: best})
				}
			}
		} else {
			b.Play(mv)
		}
		res.line = append(res.line, mv)
	}
	res.final = b.Score()
	res.elapsed = time.Since(t0)
	return res
}
