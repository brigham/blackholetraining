// Command labeled_eval scores a policy/value net against exactly labeled
// positions: book-format JSONL records (cells + every legal move's exact
// P1-perspective margin), such as the opening book, cmd/gap_label output, or
// the AlphaHole eval set built by black-hole-py/scripts/build_az_evalset.py.
//
// For each position it asks a strategy for a move and grades it against the
// labels: optimal% (zero regret), flip% (result class worsened) and mean
// regret in points, broken down by ply. Strategies:
//
//	random     expected value of a uniformly random legal move (analytic)
//	raw        argmax of the net's policy logits, no search
//	net/<N>    net-guided PUCT with N simulations (see -sims)
//
// Positions are evaluated in parallel (-workers); each position's search is
// seeded from -seed and its index, so results are reproducible regardless of
// worker count when -maxmillis is 0.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"math/rand"
	"os"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	bh "github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type position struct {
	entry bh.BookEntry
	board *bh.MutableBoard
}

// agg accumulates graded moves. Fractional counts let the analytic random
// baseline contribute expectations rather than samples.
type agg struct {
	N         int     `json:"n"`
	Optimal   float64 `json:"optimal"`
	Flips     float64 `json:"flips"`
	SumRegret float64 `json:"sum_regret"`
	SumMs     float64 `json:"sum_ms"`
	Unknown   int     `json:"unknown"`
}

func (a *agg) merge(o agg) {
	a.N += o.N
	a.Optimal += o.Optimal
	a.Flips += o.Flips
	a.SumRegret += o.SumRegret
	a.SumMs += o.SumMs
	a.Unknown += o.Unknown
}

type summary struct {
	N          int     `json:"n"`
	OptimalPct float64 `json:"optimal_pct"`
	FlipPct    float64 `json:"flip_pct"`
	Regret     float64 `json:"regret"`
	Ms         float64 `json:"ms"`
	Unknown    int     `json:"unknown"`
}

func (a agg) summary() summary {
	if a.N == 0 {
		return summary{}
	}
	n := float64(a.N)
	return summary{a.N, 100 * a.Optimal / n, 100 * a.Flips / n, a.SumRegret / n, a.SumMs / n, a.Unknown}
}

type strategyResult struct {
	Strategy string          `json:"strategy"`
	All      summary         `json:"all"`
	ByPly    map[int]summary `json:"by_ply"`
}

func main() {
	dataCSV := flag.String("data", "", "comma-separated book-format JSONL files of labeled positions (required)")
	weights := flag.String("weights", "", "net weights .bhn (default: embedded)")
	simsCSV := flag.String("sims", "200", "comma-separated MCTS simulation budgets (0 = skip search)")
	k := flag.Int("k", 1, "solve exactly once empties <= k (1 = rules only)")
	c := flag.Float64("c", 1.6, "PUCT exploration constant")
	maxMillis := flag.Int("maxmillis", 0, "wall-clock cap per move in ms (0 = none; nonzero breaks reproducibility)")
	perPly := flag.Int("perply", 0, "use at most this many positions per ply (0 = all), first-come in file order")
	pliesCSV := flag.String("plies", "", "only evaluate these plies (default: all)")
	workers := flag.Int("workers", runtime.NumCPU(), "parallel workers")
	seed := flag.Int64("seed", 7, "rng seed")
	jsonOut := flag.String("json", "", "write results JSON here")
	noRaw := flag.Bool("noraw", false, "skip the raw-policy strategy")
	tanh := flag.Bool("tanh", false, "map exact margins to tanh(margin/vscale) (AlphaHole nets) instead of clipping")
	vscale := flag.Float64("vscale", 0, "net value margin scale (0 = AZValueScale)")
	wdl := flag.Float64("wdl", 0, "search on win/draw/loss first, margin second, with this margin weight (MCTSConfig.NetWDLMargin; needs a WDL head; 0 = off)")
	flag.Parse()

	if *dataCSV == "" {
		fmt.Fprintln(os.Stderr, "labeled_eval: -data is required")
		os.Exit(2)
	}
	var plyFilter map[int]bool
	if *pliesCSV != "" {
		plyFilter = map[int]bool{}
		for _, p := range splitInts(*pliesCSV) {
			plyFilter[p] = true
		}
	}

	positions, err := loadPositions(strings.Split(*dataCSV, ","), *perPly, plyFilter)
	if err != nil {
		fmt.Fprintf(os.Stderr, "labeled_eval: %v\n", err)
		os.Exit(1)
	}
	net, err := loadNet(*weights)
	if err != nil {
		fmt.Fprintf(os.Stderr, "labeled_eval: %v\n", err)
		os.Exit(1)
	}
	if *wdl > 0 && !net.HasWDL() {
		fmt.Fprintln(os.Stderr, "labeled_eval: -wdl needs a net with a WDL head")
		os.Exit(1)
	}
	fmt.Printf("%d labeled positions, net=%s, k=%d, c=%.2f, workers=%d\n\n",
		len(positions), orDefault(*weights, "embedded"), *k, *c, *workers)

	var results []strategyResult
	results = append(results, run("random", positions, *workers, func(i int, p position, a *agg) {
		// Expected grade of a uniformly random legal move.
		n := float64(len(p.entry.Moves))
		for _, m := range p.entry.Moves {
			regret, flip, _ := p.entry.ScoreMove(m.Move)
			a.SumRegret += float64(regret) / n
			if regret == 0 {
				a.Optimal += 1 / n
			}
			if flip {
				a.Flips += 1 / n
			}
		}
		a.N++
	}))
	if !*noRaw {
		results = append(results, run("raw", positions, *workers, func(i int, p position, a *agg) {
			policy, _ := net.Forward(p.board)
			best, bestL := int8(-1), float32(math.Inf(-1))
			for _, mv := range p.board.EmptyIndices() {
				if policy[mv] > bestL {
					best, bestL = mv, policy[mv]
				}
			}
			grade(a, p.entry, best, 0)
		}))
	}
	for _, sims := range splitInts(*simsCSV) {
		if sims <= 0 {
			continue
		}
		results = append(results, run(fmt.Sprintf("net/%d", sims), positions, *workers, func(i int, p position, a *agg) {
			cfg := bh.MCTSConfig{
				Simulations:   sims,
				MaxMillis:     *maxMillis,
				K:             *k,
				Exploration:   *c,
				Net:           net,
				NetValueTanh:  *tanh,
				NetValueScale: *vscale,
				NetWDLMargin:  *wdl,
				Rng:           rand.New(rand.NewSource(*seed + int64(i))),
			}
			st := time.Now()
			res := bh.MCTSSearch(p.board, cfg)
			grade(a, p.entry, res.Move, float64(time.Since(st).Microseconds())/1000)
		}))
	}

	printTable(results)

	if *jsonOut != "" {
		out := map[string]any{
			"config": map[string]any{
				"data": *dataCSV, "weights": *weights, "sims": *simsCSV, "k": *k, "c": *c,
				"maxmillis": *maxMillis, "tanh": *tanh, "vscale": *vscale, "wdl": *wdl, "perply": *perPly, "plies": *pliesCSV, "seed": *seed,
				"positions": len(positions),
			},
			"results": results,
		}
		b, _ := json.MarshalIndent(out, "", "  ")
		if err := os.WriteFile(*jsonOut, append(b, '\n'), 0o644); err != nil {
			fmt.Fprintf(os.Stderr, "labeled_eval: write %s: %v\n", *jsonOut, err)
			os.Exit(1)
		}
	}
}

func grade(a *agg, entry bh.BookEntry, mv int8, ms float64) {
	a.N++
	a.SumMs += ms
	regret, flip, ok := entry.ScoreMove(mv)
	if !ok {
		a.Unknown++
		return
	}
	a.SumRegret += float64(regret)
	if regret == 0 {
		a.Optimal++
	}
	if flip {
		a.Flips++
	}
}

// run evaluates fn over all positions in parallel and aggregates by ply.
func run(name string, positions []position, workers int, fn func(i int, p position, a *agg)) strategyResult {
	type part struct {
		ply int
		a   agg
	}
	jobs := make(chan int)
	parts := make(chan part, workers)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				var a agg
				fn(i, positions[i], &a)
				parts <- part{int(positions[i].entry.Ply), a}
			}
		}()
	}
	go func() {
		for i := range positions {
			jobs <- i
		}
		close(jobs)
	}()
	go func() { wg.Wait(); close(parts) }()

	var all agg
	byPly := map[int]*agg{}
	for p := range parts {
		all.merge(p.a)
		if byPly[p.ply] == nil {
			byPly[p.ply] = &agg{}
		}
		byPly[p.ply].merge(p.a)
	}
	res := strategyResult{Strategy: name, All: all.summary(), ByPly: map[int]summary{}}
	for ply, a := range byPly {
		res.ByPly[ply] = a.summary()
	}
	return res
}

func printTable(results []strategyResult) {
	plySet := map[int]bool{}
	for _, r := range results {
		for p := range r.ByPly {
			plySet[p] = true
		}
	}
	var plies []int
	for p := range plySet {
		plies = append(plies, p)
	}
	sort.Ints(plies)

	fmt.Printf("%-10s %6s %9s %8s %8s %9s\n", "strategy", "n", "optimal%", "flip%", "regret", "ms/move")
	for _, r := range results {
		row := func(label string, s summary) {
			fmt.Printf("%-10s %6d %8.1f%% %7.1f%% %8.3f %9.2f\n", label, s.N, s.OptimalPct, s.FlipPct, s.Regret, s.Ms)
		}
		row(r.Strategy, r.All)
		for _, p := range plies {
			if s, ok := r.ByPly[p]; ok {
				row(fmt.Sprintf("  ply %d", p), s)
			}
		}
	}
}

func loadPositions(paths []string, perPly int, plyFilter map[int]bool) ([]position, error) {
	var out []position
	count := map[int]int{}
	for _, path := range paths {
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 1<<20), 1<<20)
		line := 0
		for sc.Scan() {
			line++
			var e bh.BookEntry
			if err := json.Unmarshal(sc.Bytes(), &e); err != nil {
				f.Close()
				return nil, fmt.Errorf("%s:%d: %v", path, line, err)
			}
			ply := int(e.Ply)
			if plyFilter != nil && !plyFilter[ply] {
				continue
			}
			if perPly > 0 && count[ply] >= perPly {
				continue
			}
			if len(e.Moves) == 0 {
				continue // terminal or unlabeled
			}
			b, err := bh.BoardFromCells(e.Cells[:])
			if err != nil {
				f.Close()
				return nil, fmt.Errorf("%s:%d: %v", path, line, err)
			}
			if int(b.Filled()) != ply || b.NextMove() != e.NextMove {
				f.Close()
				return nil, fmt.Errorf("%s:%d: ply/next_move disagree with cells", path, line)
			}
			count[ply]++
			out = append(out, position{e, b})
		}
		f.Close()
		if err := sc.Err(); err != nil {
			return nil, fmt.Errorf("%s: %v", path, err)
		}
	}
	return out, nil
}

func loadNet(path string) (*bh.AZNet, error) {
	if path == "" {
		if n := bh.DefaultNet(); n != nil {
			return n, nil
		}
		return nil, fmt.Errorf("no embedded net (non-6-row build)")
	}
	return bh.LoadNetFile(path)
}

func splitInts(csv string) []int {
	var out []int
	for _, tok := range strings.Split(csv, ",") {
		tok = strings.TrimSpace(tok)
		if tok == "" {
			continue
		}
		v, err := strconv.Atoi(tok)
		if err != nil {
			fmt.Fprintf(os.Stderr, "bad integer %q\n", tok)
			os.Exit(2)
		}
		out = append(out, v)
	}
	return out
}

func orDefault(s, d string) string {
	if s == "" {
		return d
	}
	return s
}
