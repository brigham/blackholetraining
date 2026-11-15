// Command selfplay generates AlphaZero-style training data for the policy/value
// net by having net+MCTS (pkg/blackhole) play games against itself.
//
// For every position where the net is actually consulted (above the K-frontier;
// at or below it the exact solver plays perfectly), it records:
//
//   - the position (cells + whose turn),
//   - the ROOT VISIT COUNTS from MCTS -- the improved policy pi that the net is
//     trained toward (search is a policy-improvement operator), and
//   - z, the game's final P1 margin. Because every game's endgame tail is solved
//     EXACTLY, z is a near-zero-variance value target, not a noisy rollout.
//
// Exploration comes from (a) Dirichlet noise mixed into the root priors and
// (b) sampling the played opening move in proportion to visit counts
// (temperature). Without these, self-play collapses to one repeated line.
//
// Playout-cap randomization (KataGo; -pfull < 1): each move is searched in full
// (-sims, with root noise) only with probability -pfull, else with a cheap
// -fastsims search and no noise. Every position still gets a value target, but
// only full searches (record "full": true) are good policy targets, so the
// trainer should mask the policy loss on the rest. More games per CPU-hour.
//
// Endgame coverage (both off by default):
//
//   - -exactempties E: positions with <= E empty cells get z = their EXACT
//     minimax value (pkg solver, rules only -- no book) instead of the game's
//     final margin, and are marked "exact". Removes value-target noise from
//     imperfect self-play in the part of the game that is pure arithmetic.
//   - -horizonz (with -exactempties E): positions with > E empties get z =
//     the exact value of the game's first position at <= E empties (the
//     "horizon") instead of the final margin, so their target no longer
//     carries the noise of the net's own mistakes after the horizon. Marked
//     "horizon".
//   - -prandom p: with probability p a game plays one uniformly random move at
//     a uniformly chosen ply in [-tempmoves, -randmaxply], so endgames are not
//     all drawn from the net's own narrow line of play. Recorded positions at
//     or before that ply get a z distorted by the random move, so unless exact
//     they are marked "novalue" (their policy target is still valid; the
//     trainer masks or drops them). Records after it are marked "rand".
//
// Output is JSONL, one record per net-consulted position, consumed by
// black-hole-py/scripts/alphahole.py (and the older scripts/train_selfplay.py).
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"math/rand"
	"os"
	"sync"
	"sync/atomic"
	"time"

	bh "github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type sample struct {
	Cells    []int8  `json:"cells"`
	NextMove int     `json:"next_move"`
	Moves    []int8  `json:"moves"`
	Visits   []int   `json:"visits"`
	Z        int     `json:"z"` // final P1 margin of the game (near-exact)
	Ply      int     `json:"ply"`
	Q        float64 `json:"q"`                 // root mean search value, mover perspective, net value space
	Full     bool    `json:"full"`              // full search (policy target valid); false = fast playout-cap search
	Exact    bool    `json:"exact,omitempty"`   // Z is this position's exact value (-exactempties), not the game's result
	Rand     bool    `json:"rand,omitempty"`    // game took a random move earlier (-prandom)
	NoValue  bool    `json:"novalue,omitempty"` // Z is distorted by a later random move: not a value target
	Horizon  bool    `json:"horizon,omitempty"` // Z is the exact value at the game's -exactempties horizon (-horizonz)
}

// gameConfig holds the per-game search and exploration settings.
type gameConfig struct {
	net            *bh.AZNet
	sims, fastSims int
	pFull          float64
	k              int
	c              float64
	alpha, eps     float64
	temp           float64
	tempMoves      int
	tanh           bool
	vscale         float64
	wdl            float64
	exactEmpties   int
	horizonZ       bool
	pRandom        float64
	randMaxPly     int
}

func main() {
	games := flag.Int("games", 500, "number of self-play games")
	sims := flag.Int("sims", 400, "MCTS simulations per move")
	k := flag.Int("k", 12, "solve exactly once empties <= k")
	c := flag.Float64("c", 1.6, "PUCT exploration constant")
	alpha := flag.Float64("alpha", 0.5, "root Dirichlet alpha (0 disables)")
	eps := flag.Float64("eps", 0.25, "root Dirichlet mixing weight")
	temp := flag.Float64("temp", 1.0, "visit-count temperature for move sampling")
	tempMoves := flag.Int("tempmoves", 20, "sample (not argmax) the move for plies < this")
	workers := flag.Int("workers", 4, "parallel game workers")
	out := flag.String("out", "selfplay.jsonl", "output JSONL path")
	weights := flag.String("weights", "", "load net from this .bhn file (default: embedded)")
	seed := flag.Int64("seed", 1, "base rng seed (per-game seed = base+game)")
	pFull := flag.Float64("pfull", 1, "playout-cap randomization: probability a move gets a full -sims search")
	fastSims := flag.Int("fastsims", 0, "simulations for the non-full (fast) searches when -pfull < 1")
	tanh := flag.Bool("tanh", false, "map exact margins to tanh(margin/vscale) (AlphaHole nets) instead of clipping")
	vscale := flag.Float64("vscale", 0, "net value margin scale (0 = AZValueScale)")
	wdl := flag.Float64("wdl", 0, "search on win/draw/loss first, margin second, with this margin weight (MCTSConfig.NetWDLMargin; needs a WDL head; 0 = off)")
	exactEmpties := flag.Int("exactempties", 0, "label positions with <= this many empties with their exact value (0 = off)")
	horizonZ := flag.Bool("horizonz", false, "with -exactempties: label earlier positions with the exact value at the game's horizon instead of its final margin")
	pRandom := flag.Float64("prandom", 0, "probability a game plays one uniformly random move (endgame diversity)")
	randMaxPly := flag.Int("randmaxply", 16, "latest ply for the -prandom move (earliest is -tempmoves)")
	flag.Parse()
	if *pRandom > 0 && *randMaxPly < *tempMoves {
		fmt.Println("-randmaxply must be >= -tempmoves")
		os.Exit(2)
	}
	if *horizonZ && *exactEmpties <= 0 {
		fmt.Println("-horizonz needs -exactempties > 0")
		os.Exit(2)
	}
	if *pFull < 1 && *fastSims <= 0 {
		fmt.Println("-pfull < 1 needs -fastsims > 0")
		os.Exit(2)
	}

	var net *bh.AZNet
	if *weights == "" {
		net = bh.DefaultNet()
	} else if n, err := bh.LoadNetFile(*weights); err != nil {
		fmt.Printf("load weights %s: %v\n", *weights, err)
		os.Exit(1)
	} else {
		net = n
	}
	if net == nil {
		fmt.Println("no net (non-6-row build or missing weights)")
		os.Exit(1)
	}
	if *wdl > 0 && !net.HasWDL() {
		fmt.Println("-wdl needs a net with a WDL head")
		os.Exit(1)
	}

	f, err := os.Create(*out)
	if err != nil {
		fmt.Printf("create %s: %v\n", *out, err)
		os.Exit(1)
	}
	defer f.Close()
	w := bufio.NewWriter(f)
	defer w.Flush()

	gc := gameConfig{
		net: net, sims: *sims, fastSims: *fastSims, pFull: *pFull, k: *k, c: *c,
		alpha: *alpha, eps: *eps, temp: *temp, tempMoves: *tempMoves, tanh: *tanh, vscale: *vscale, wdl: *wdl,
		exactEmpties: *exactEmpties, horizonZ: *horizonZ, pRandom: *pRandom, randMaxPly: *randMaxPly,
	}
	jobs := make(chan int)
	results := make(chan gameResult, *workers)
	var wg sync.WaitGroup

	// Workers play games; each game is deterministic in its own seed.
	for i := 0; i < *workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for g := range jobs {
				rng := rand.New(rand.NewSource(*seed + int64(g)))
				results <- playGame(gc, rng)
			}
		}()
	}
	go func() {
		for g := 0; g < *games; g++ {
			jobs <- g
		}
		close(jobs)
	}()
	go func() { wg.Wait(); close(results) }()

	// Writer + progress.
	enc := json.NewEncoder(w)
	var nPos int64
	var nGames int64
	var sumLen, winsP1, wins, draws, nExact, nRand, nNoValue int64
	t0 := time.Now()
	for buf := range results {
		for _, s := range buf.samples {
			if err := enc.Encode(&s); err != nil {
				fmt.Printf("encode: %v\n", err)
				os.Exit(1)
			}
			if s.Exact {
				nExact++
			}
			if s.Rand {
				nRand++
			}
			if s.NoValue {
				nNoValue++
			}
		}
		atomic.AddInt64(&nPos, int64(len(buf.samples)))
		g := atomic.AddInt64(&nGames, 1)
		sumLen += int64(len(buf.samples))
		switch z := buf.z; {
		case z > 0:
			winsP1++
			wins++
		case z < 0:
			wins++
		default:
			draws++
		}
		if g%50 == 0 || g == int64(*games) {
			fmt.Printf("  %d/%d games  %d positions  %.1f games/s\n",
				g, *games, atomic.LoadInt64(&nPos), float64(g)/time.Since(t0).Seconds())
		}
	}
	fmt.Printf("Done: %d games, %d positions in %s\n", nGames, nPos, time.Since(t0).Round(time.Second))
	if nGames > 0 {
		fmt.Printf("  avg net-consulted plies/game=%.1f  decisive=%.0f%% (P1 won %.0f%% of decisive)  draws=%.0f%%\n",
			float64(sumLen)/float64(nGames), 100*float64(wins)/float64(nGames),
			100*float64(winsP1)/math.Max(1, float64(wins)), 100*float64(draws)/float64(nGames))
		if gc.exactEmpties > 0 || gc.pRandom > 0 {
			fmt.Printf("  exact-labeled=%.0f%%  after-random-move=%.0f%%  no-value (before it)=%.0f%%\n",
				100*float64(nExact)/math.Max(1, float64(nPos)), 100*float64(nRand)/math.Max(1, float64(nPos)),
				100*float64(nNoValue)/math.Max(1, float64(nPos)))
		}
	}
}

// gameResult is one game's recorded samples plus its stats.
type gameResult struct {
	samples []sample
	z       int // final P1 margin
}

func playGame(gc gameConfig, rng *rand.Rand) gameResult {
	board := bh.NewMutableBoard()
	var buf []sample
	randPly := -1
	if gc.pRandom > 0 && rng.Float64() < gc.pRandom {
		randPly = gc.tempMoves + rng.Intn(gc.randMaxPly-gc.tempMoves+1)
	}
	for !board.IsGameOver() {
		full := gc.pFull >= 1 || rng.Float64() < gc.pFull
		cfg := bh.MCTSConfig{
			Simulations:   gc.sims,
			K:             gc.k,
			Exploration:   gc.c,
			Net:           gc.net,
			NetValueTanh:  gc.tanh,
			NetValueScale: gc.vscale,
			NetWDLMargin:  gc.wdl,
			Rng:           rng,
		}
		if full {
			cfg.DirichletAlpha, cfg.DirichletEps = gc.alpha, gc.eps
		} else {
			cfg.Simulations = gc.fastSims
		}
		res := bh.MCTSSearch(board, cfg)
		ply := int(board.Filled())

		var mv int8
		if len(res.Moves) > 0 {
			// Net-consulted position (above the frontier): record it.
			cells := board.Cells()
			s := sample{
				Cells:    append([]int8(nil), cells[:]...),
				NextMove: int(board.NextMove()),
				Moves:    append([]int8(nil), res.Moves...),
				Visits:   append([]int(nil), res.Visits...),
				Ply:      ply,
				Q:        res.RootValue,
				Full:     full,
				Rand:     randPly >= 0 && ply > randPly,
			}
			if len(res.Moves) <= gc.exactEmpties {
				_, s.Z = bh.GetBestMove(board, false)
				s.Exact = true
			}
			buf = append(buf, s)
			switch {
			case ply == randPly:
				mv = res.Moves[rng.Intn(len(res.Moves))]
			case ply < gc.tempMoves:
				mv = sampleByVisits(res.Moves, res.Visits, gc.temp, rng)
			default:
				// Search's own pick: the visit leader, overridden by any
				// strictly better proven move.
				mv = res.Move
			}
		} else {
			mv = res.Move // exact endgame move
		}
		if mv < 0 {
			break
		}
		board.Play(mv)
	}

	r := gameResult{z: board.Score()}
	// The horizon: the first exact-labeled position (positions are in ply order).
	horizonPly, horizonZ := -1, 0
	if gc.horizonZ {
		for _, s := range buf {
			if s.Exact {
				horizonPly, horizonZ = s.Ply, s.Z
				break
			}
		}
	}
	for _, s := range buf {
		if !s.Exact {
			if horizonPly >= 0 {
				s.Z, s.Horizon = horizonZ, true
				// Only a random move before the horizon distorts the target.
				s.NoValue = randPly >= 0 && s.Ply <= randPly && randPly < horizonPly
			} else {
				s.Z = r.z
				// z reflects the random move, not this position's play.
				s.NoValue = randPly >= 0 && s.Ply <= randPly
			}
		}
		r.samples = append(r.samples, s)
	}
	return r
}

// sampleByVisits draws a move with probability proportional to visits^(1/temp).
func sampleByVisits(moves []int8, visits []int, temp float64, rng *rand.Rand) int8 {
	weights := make([]float64, len(visits))
	var sum float64
	for i, v := range visits {
		wv := math.Pow(float64(v), 1.0/temp)
		weights[i] = wv
		sum += wv
	}
	if sum == 0 {
		return argmaxVisits(moves, visits)
	}
	r := rng.Float64() * sum
	for i, wv := range weights {
		r -= wv
		if r <= 0 {
			return moves[i]
		}
	}
	return moves[len(moves)-1]
}

func argmaxVisits(moves []int8, visits []int) int8 {
	best, bestV := int8(-1), -1
	for i, v := range visits {
		if v > bestV {
			bestV, best = v, moves[i]
		}
	}
	return best
}
