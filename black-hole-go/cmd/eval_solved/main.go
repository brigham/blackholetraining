// Command eval_solved measures net-guided MCTS in the ply 6-8 GAP, where there
// is no opening book, using the exact solver as ground truth. This is the
// north-star metric for self-play: the region self-play is meant to improve.
//
// Cost note -- this is why we can EVALUATE the gap even though we can't afford to
// LABEL it: labeling means solving millions of positions; evaluating means
// solving a few hundred. Per position we need only TWO exact solves:
//   - V       = exact value of the position (the optimum the mover could get), and
//   - childV  = exact value after the net's chosen move (what it actually got).
//
// The shared transposition table amortizes these across positions.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"strconv"
	"strings"
	"time"

	bh "github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	pliesCSV := flag.String("plies", "6,7,8", "plies (from start) to evaluate")
	perPly := flag.Int("perply", 30, "distinct positions per ply")
	sims := flag.Int("sims", 400, "MCTS simulations per move")
	k := flag.Int("k", 12, "solve exactly once empties <= k")
	c := flag.Float64("c", 1.6, "PUCT exploration constant")
	maxMillis := flag.Int("maxmillis", 2000, "wall-clock cap per net move in ms")
	weights := flag.String("weights", "", "load net from this .bhn file (default: embedded)")
	seed := flag.Int64("seed", 7, "rng seed")
	jsonlPath := flag.String("jsonl", "", "write one JSON record per evaluated position here (default: disabled)")
	twoscale := flag.Bool("twoscale", false, "use two-scale tanh value mapping (0.8*tanh(m/2) + 0.2*tanh(m/12))")
	flag.Parse()

	net := resolveNet(*weights)
	if net == nil {
		fmt.Println("no net (non-6-row build or missing weights)")
		return
	}

	// Per-position output lets two eval runs (e.g. before/after a training change)
	// be compared position-by-position via `line` instead of just via the noisy
	// aggregate table -- paired stats have far less variance than two independent
	// aggregates.
	var jsonlEnc *json.Encoder
	if *jsonlPath != "" {
		f, err := os.Create(*jsonlPath)
		if err != nil {
			fmt.Printf("create -jsonl file %s: %v\n", *jsonlPath, err)
			return
		}
		defer f.Close()
		jsonlEnc = json.NewEncoder(f)
	}
	var plies []int
	for _, t := range strings.Split(*pliesCSV, ",") {
		if t = strings.TrimSpace(t); t != "" {
			n, _ := strconv.Atoi(t)
			plies = append(plies, n)
		}
	}
	maxPly := 0
	for _, p := range plies {
		if p > maxPly {
			maxPly = p
		}
	}
	want := map[int]bool{}
	for _, p := range plies {
		want[p] = true
	}

	samples := sampleAtPlies(want, maxPly, *perPly, *seed)
	fmt.Printf("Sampled positions per ply: ")
	for _, p := range plies {
		fmt.Printf("ply%d=%d ", p, len(samples[p]))
	}
	fmt.Println("\n(ground truth = exact solver)")

	fmt.Printf("%-10s %6s %9s %9s %9s %9s\n", "ply", "n", "optimal%", "flip%", "regret", "ms/move")
	overall := &agg{}
	t0 := time.Now()
	for _, p := range plies {
		a := &agg{}
		for i, line := range samples[p] {
			b := replay(line)
			persp := 1
			if b.NextMove() < 0 {
				persp = -1
			}
			_, vPos := bh.GetBestMove(b, false) // exact optimum (P1-positive)

			cfg := bh.MCTSConfig{Simulations: *sims, MaxMillis: *maxMillis, K: *k,
				Exploration: *c, Net: net, Rng: rand.New(rand.NewSource(*seed + int64(i))),
				NetValueTwoScale: *twoscale, NetValueScale: 2.0, NetValueScale2: 12.0}
			st := time.Now()
			res := bh.MCTSSearch(b, cfg)
			ms := float64(time.Since(st).Microseconds()) / 1000.0

			b.Play(res.Move)
			_, vChild := bh.GetBestMove(b, false) // value the net secured (P1-positive)
			b.Undo()

			moverOpt := persp * vPos
			moverChosen := persp * vChild
			regret := moverOpt - moverChosen
			if regret < 0 {
				regret = 0
			}
			flip := sign(moverChosen) < sign(moverOpt)
			a.add(float64(regret), flip, ms)
			overall.add(float64(regret), flip, ms)

			if jsonlEnc != nil {
				rec := posRecord{
					Line:       line,
					Ply:        p,
					Opt:        moverOpt,
					ChosenMove: res.Move,
					Chosen:     moverChosen,
					Regret:     regret,
					Flip:       flip,
					Optimal:    regret == 0,
					Sims:       res.Simulations,
					Proven:     res.Proven,
					Ms:         ms,
				}
				if err := jsonlEnc.Encode(rec); err != nil {
					fmt.Printf("write -jsonl record: %v\n", err)
					return
				}
			}
		}
		printRow(fmt.Sprintf("ply %d", p), a)
	}
	printRow("ALL", overall)
	fmt.Printf("(%.0fs total)\n", time.Since(t0).Seconds())
}

// posRecord is one line of the -jsonl output: everything needed to compare
// this exact position across two eval runs (join on Line).
type posRecord struct {
	Line       []int8  `json:"line"`
	Ply        int     `json:"ply"`
	Opt        int     `json:"opt"`
	ChosenMove int8    `json:"chosen_move"`
	Chosen     int     `json:"chosen"`
	Regret     int     `json:"regret"`
	Flip       bool    `json:"flip"`
	Optimal    bool    `json:"optimal"`
	Sims       int     `json:"sims"`
	Proven     bool    `json:"proven"`
	Ms         float64 `json:"ms"`
}

type agg struct {
	n, optimal, flips int
	sumRegret, sumMs  float64
}

func (a *agg) add(regret float64, flip bool, ms float64) {
	a.n++
	a.sumRegret += regret
	a.sumMs += ms
	if regret == 0 {
		a.optimal++
	}
	if flip {
		a.flips++
	}
}

func printRow(name string, a *agg) {
	if a.n == 0 {
		fmt.Printf("%-10s %6d\n", name, 0)
		return
	}
	pct := func(x int) float64 { return 100 * float64(x) / float64(a.n) }
	fmt.Printf("%-10s %6d %8.1f%% %8.1f%% %9.3f %9.1f\n",
		name, a.n, pct(a.optimal), pct(a.flips), a.sumRegret/float64(a.n), a.sumMs/float64(a.n))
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

// sampleAtPlies collects distinct (canonical) positions reached by random play
// at each wanted ply.
func sampleAtPlies(want map[int]bool, maxPly, perPly int, seed int64) map[int][][]int8 {
	rng := rand.New(rand.NewSource(seed))
	out := map[int][][]int8{}
	seen := map[uint64]bool{}
	done := func() bool {
		for p := range want {
			if len(out[p]) < perPly {
				return false
			}
		}
		return true
	}
	for tries := 0; tries < perPly*2000 && !done(); tries++ {
		b := bh.NewMutableBoard()
		var line []int8
		for ply := 0; ply <= maxPly && !b.IsGameOver(); ply++ {
			if want[ply] && len(out[ply]) < perPly {
				if h := b.CanonicalHash(); !seen[h] {
					seen[h] = true
					out[ply] = append(out[ply], append([]int8(nil), line...))
				}
			}
			empties := b.EmptyIndices()
			m := empties[rng.Intn(len(empties))]
			b.Play(m)
			line = append(line, m)
		}
	}
	return out
}

func replay(line []int8) *bh.MutableBoard {
	b := bh.NewMutableBoard()
	for _, m := range line {
		b.Play(m)
	}
	return b
}

// resolveNet returns the file-loaded net when a path is given, else the embedded
// default. Lets the iteration loop swap weights without a Go rebuild.
func resolveNet(path string) *bh.AZNet {
	if path == "" {
		return bh.DefaultNet()
	}
	net, err := bh.LoadNetFile(path)
	if err != nil {
		fmt.Printf("load weights %s: %v\n", path, err)
		return nil
	}
	return net
}
