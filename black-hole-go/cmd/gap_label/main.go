// Command gap_label samples on-policy "gap" positions (plies just past the
// opening book's frontier) via net-guided MCTS self-play, then labels each
// sampled position EXACTLY with the minimax solver, writing JSONL in the same
// record format as the opening book (see pkg/blackhole.BookEntry). The output
// is meant to be concatenated with the opening book and consumed unchanged by
// black-hole-py/scripts/train_az_net.py.
//
// Phase 1 (sampling) plays truncated self-play games from the empty board,
// sampling every move from the net-guided MCTS root visit distribution
// (Dirichlet-noised priors, temperature sampling -- same exploration idioms as
// cmd/selfplay), and stops each game once it reaches the deepest target ply.
// Along the way it snapshots the first `perply` DISTINCT (by canonical hash)
// positions seen at each target ply.
//
// Phase 2 (labeling) replays each stored snapshot from its move sequence and
// calls EvaluateMoves for an exact, full-window score of every legal child --
// i.e. perfect play, not a search estimate -- in parallel across workers
// sharing the package's global transposition table.
package main

import (
	"bufio"
	"encoding/json"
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

// snapshot is a stored sampling-phase position: the move sequence from the
// empty board that reaches it, and the target ply it was collected for.
type snapshot struct {
	line []int8
	ply  int
}

func main() {
	perPly := flag.Int("perply", 100, "distinct positions to collect per target ply")
	pliesFlag := flag.String("plies", "6,7,8", "comma-separated target plies")
	sims := flag.Int("sims", 200, "MCTS simulations per sampling move")
	k := flag.Int("k", 0, "MCTS solver-handoff K during sampling (0 = cheap, no exact solves while sampling)")
	c := flag.Float64("c", 1.6, "PUCT exploration constant")
	alpha := flag.Float64("alpha", 0.5, "root Dirichlet alpha (0 disables)")
	eps := flag.Float64("eps", 0.25, "root Dirichlet mixing weight")
	temp := flag.Float64("temp", 1.0, "visit-count temperature for move sampling")
	seed := flag.Int64("seed", 1, "base rng seed (per-game seed = base+game index)")
	workers := flag.Int("workers", 4, "parallel workers for the labeling phase")
	out := flag.String("out", "gap_labels.jsonl", "output JSONL path")
	weights := flag.String("weights", "", "load net from this .bhn file (default: embedded)")
	flag.Parse()

	plies, err := parsePlies(*pliesFlag)
	if err != nil {
		fmt.Printf("bad -plies: %v\n", err)
		os.Exit(1)
	}
	maxPly := 0
	for _, p := range plies {
		if p > maxPly {
			maxPly = p
		}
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

	// ---- Phase 1: sampling ----
	t0 := time.Now()
	collected, gamesPlayed, dedupeAttempts, dedupeHits := samplePositions(net, plies, maxPly, *perPly, *sims, *k, *c, *alpha, *eps, *temp, *seed)
	phase1Secs := time.Since(t0).Seconds()

	var dedupeRate float64
	if dedupeAttempts > 0 {
		dedupeRate = 100 * float64(dedupeHits) / float64(dedupeAttempts)
	}
	fmt.Printf("Phase 1 done: %d games, %s, dedupe hit rate %.1f%%\n", gamesPlayed, time.Since(t0).Round(time.Millisecond), dedupeRate)
	for _, p := range plies {
		fmt.Printf("  ply %d: %d/%d positions\n", p, len(collected[p]), *perPly)
	}

	// Flatten into a deterministic, index-addressable order: plies in the
	// order given by -plies, then collection order within each ply.
	var all []snapshot
	for _, p := range plies {
		all = append(all, collected[p]...)
	}

	// ---- Phase 2: labeling ----
	t1 := time.Now()
	entries := make([]bh.BookEntry, len(all))
	elapsed := make([]time.Duration, len(all))

	jobs := make(chan int)
	var wg sync.WaitGroup
	for wIdx := 0; wIdx < *workers; wIdx++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				snap := all[idx]
				board := bh.NewMutableBoard()
				for _, mv := range snap.line {
					board.Play(mv)
				}
				start := time.Now()
				scored := bh.EvaluateMoves(board, false)
				elapsed[idx] = time.Since(start)
				entries[idx] = buildEntry(board, scored)
			}
		}()
	}
	go func() {
		for idx := range all {
			jobs <- idx
		}
		close(jobs)
	}()
	wg.Wait()
	phase2Secs := time.Since(t1).Seconds()

	// ---- Write output ----
	f, err := os.Create(*out)
	if err != nil {
		fmt.Printf("create %s: %v\n", *out, err)
		os.Exit(1)
	}
	w := bufio.NewWriter(f)
	enc := json.NewEncoder(w)
	for i := range entries {
		if err := enc.Encode(&entries[i]); err != nil {
			fmt.Printf("encode: %v\n", err)
			os.Exit(1)
		}
	}
	if err := w.Flush(); err != nil {
		fmt.Printf("flush: %v\n", err)
		os.Exit(1)
	}
	f.Close()

	// ---- Timing report ----
	byPly := make(map[int][]time.Duration)
	for i, snap := range all {
		byPly[snap.ply] = append(byPly[snap.ply], elapsed[i])
	}

	type plyStat struct {
		Ply             int     `json:"ply"`
		Count           int     `json:"count"`
		MeanMs          float64 `json:"mean_ms"`
		MedianMs        float64 `json:"median_ms"`
		P90Ms           float64 `json:"p90_ms"`
		MaxMs           float64 `json:"max_ms"`
		Projected20kSec float64 `json:"projected_20000_positions_sec"`
	}
	var plyStats []plyStat

	fmt.Println("\nTiming (labeling phase, per target ply):")
	for _, p := range plies {
		durs := byPly[p]
		mean, median, p90, max := durStats(durs)
		projected := mean * 20000 / float64(*workers) / 1000
		fmt.Printf("  ply %-2d  n=%-5d  mean=%.1fms  median=%.1fms  p90=%.1fms  max=%.1fms  -> 20000 positions @ %d workers ~= %.1fs\n",
			p, len(durs), mean, median, p90, max, *workers, projected)
		plyStats = append(plyStats, plyStat{
			Ply: p, Count: len(durs), MeanMs: mean, MedianMs: median, P90Ms: p90, MaxMs: max,
			Projected20kSec: projected,
		})
	}

	var overallSec float64
	for _, d := range elapsed {
		overallSec += d.Seconds()
	}
	posPerSec := 0.0
	if phase2Secs > 0 {
		posPerSec = float64(len(all)) / phase2Secs
	}
	fmt.Printf("\nPhase 1 (sampling): %.2fs   Phase 2 (labeling): %.2fs   positions/sec (wall, %d workers): %.1f\n",
		phase1Secs, phase2Secs, *workers, posPerSec)
	fmt.Printf("Wrote %d records to %s\n", len(entries), *out)

	// ---- Meta file ----
	meta := struct {
		Flags struct {
			PerPly  int     `json:"perply"`
			Plies   string  `json:"plies"`
			Sims    int     `json:"sims"`
			K       int     `json:"k"`
			C       float64 `json:"c"`
			Alpha   float64 `json:"alpha"`
			Eps     float64 `json:"eps"`
			Temp    float64 `json:"temp"`
			Seed    int64   `json:"seed"`
			Workers int     `json:"workers"`
			Out     string  `json:"out"`
			Weights string  `json:"weights"`
		} `json:"flags"`
		GamesPlayed     int       `json:"games_played"`
		DedupeAttempts  int       `json:"dedupe_attempts"`
		DedupeHits      int       `json:"dedupe_hits"`
		DedupeHitRate   float64   `json:"dedupe_hit_rate_pct"`
		TotalPositions  int       `json:"total_positions"`
		Phase1Seconds   float64   `json:"phase1_seconds"`
		Phase2Seconds   float64   `json:"phase2_seconds"`
		PositionsPerSec float64   `json:"positions_per_sec"`
		PlyStats        []plyStat `json:"ply_stats"`
	}{}
	meta.Flags.PerPly = *perPly
	meta.Flags.Plies = *pliesFlag
	meta.Flags.Sims = *sims
	meta.Flags.K = *k
	meta.Flags.C = *c
	meta.Flags.Alpha = *alpha
	meta.Flags.Eps = *eps
	meta.Flags.Temp = *temp
	meta.Flags.Seed = *seed
	meta.Flags.Workers = *workers
	meta.Flags.Out = *out
	meta.Flags.Weights = *weights
	meta.GamesPlayed = gamesPlayed
	meta.DedupeAttempts = dedupeAttempts
	meta.DedupeHits = dedupeHits
	meta.DedupeHitRate = dedupeRate
	meta.TotalPositions = len(all)
	meta.Phase1Seconds = phase1Secs
	meta.Phase2Seconds = phase2Secs
	meta.PositionsPerSec = posPerSec
	meta.PlyStats = plyStats

	metaBytes, err := json.MarshalIndent(&meta, "", "  ")
	if err != nil {
		fmt.Printf("marshal meta: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(*out+".meta.json", metaBytes, 0o644); err != nil {
		fmt.Printf("write meta: %v\n", err)
		os.Exit(1)
	}
}

// samplePositions plays truncated net-guided self-play games from the empty
// board, collecting up to perPly distinct (by canonical hash) positions at
// each target ply. Single-threaded and deterministic given the base seed.
func samplePositions(net *bh.AZNet, plies []int, maxPly, perPly, sims, k int, c, alpha, eps, temp float64, seed int64) (collected map[int][]snapshot, gamesPlayed, dedupeAttempts, dedupeHits int) {
	isTarget := make(map[int]bool, len(plies))
	for _, p := range plies {
		isTarget[p] = true
	}
	collected = make(map[int][]snapshot, len(plies))
	seen := make(map[int]map[uint64]bool, len(plies))
	for _, p := range plies {
		seen[p] = make(map[uint64]bool)
	}

	needMore := func() bool {
		for _, p := range plies {
			if len(collected[p]) < perPly {
				return true
			}
		}
		return false
	}

	t0 := time.Now()
	for game := 0; needMore(); game++ {
		gamesPlayed = game + 1
		rng := rand.New(rand.NewSource(seed + int64(game)))
		board := bh.NewMutableBoard()
		var line []int8
		for int(board.Filled()) < maxPly && !board.IsGameOver() {
			cfg := bh.MCTSConfig{
				Simulations:    sims,
				K:              k,
				Exploration:    c,
				Net:            net,
				DirichletAlpha: alpha,
				DirichletEps:   eps,
				Rng:            rng,
			}
			res := bh.MCTSSearch(board, cfg)

			var mv int8
			if len(res.Moves) > 0 {
				mv = sampleByVisits(res.Moves, res.Visits, temp, rng)
			} else {
				mv = res.Move
			}
			if mv < 0 {
				break
			}
			board.Play(mv)
			line = append(line, mv)

			ply := int(board.Filled())
			if isTarget[ply] && len(collected[ply]) < perPly {
				dedupeAttempts++
				h := board.CanonicalHash()
				if seen[ply][h] {
					dedupeHits++
				} else {
					seen[ply][h] = true
					collected[ply] = append(collected[ply], snapshot{
						line: append([]int8(nil), line...),
						ply:  ply,
					})
				}
			}
			if !needMore() {
				break
			}
		}

		if gamesPlayed%50 == 0 {
			var parts []string
			for _, p := range plies {
				parts = append(parts, fmt.Sprintf("ply%d=%d/%d", p, len(collected[p]), perPly))
			}
			rate := 0.0
			if dedupeAttempts > 0 {
				rate = 100 * float64(dedupeHits) / float64(dedupeAttempts)
			}
			fmt.Printf("  phase1: %d games  %s  dedupe_hit_rate=%.1f%%  (%.1f games/s)\n",
				gamesPlayed, strings.Join(parts, " "), rate, float64(gamesPlayed)/time.Since(t0).Seconds())
		}
	}
	return collected, gamesPlayed, dedupeAttempts, dedupeHits
}

// buildEntry turns an exactly-scored position into a book-format record.
func buildEntry(board *bh.MutableBoard, scored []bh.MoveScore) bh.BookEntry {
	nextMove := board.NextMove()
	maximizing := nextMove > 0

	moves := make([]bh.BookMoveScore, len(scored))
	bestMove := int8(-1)
	var bestScore int
	for i, ms := range scored {
		moves[i] = bh.BookMoveScore{Move: ms.Move, Score: ms.Score}
		switch {
		case i == 0:
			bestMove, bestScore = ms.Move, ms.Score
		case maximizing && ms.Score > bestScore:
			bestMove, bestScore = ms.Move, ms.Score
		case !maximizing && ms.Score < bestScore:
			bestMove, bestScore = ms.Move, ms.Score
		}
	}

	return bh.BookEntry{
		Version:    bh.OpeningBookVersion,
		Hash:       fmt.Sprintf("%016x", board.CanonicalHash()),
		Ply:        board.Filled(),
		NextMove:   nextMove,
		Score:      bestScore,
		BestMove:   bestMove,
		Moves:      moves,
		Cells:      board.Cells(),
		UseWinLoss: false,
	}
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

func parsePlies(s string) ([]int, error) {
	parts := strings.Split(s, ",")
	out := make([]int, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		v, err := strconv.Atoi(p)
		if err != nil {
			return nil, fmt.Errorf("invalid ply %q: %w", p, err)
		}
		out = append(out, v)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no plies given")
	}
	return out, nil
}

// durStats returns mean, median, p90, max (all in milliseconds) of durs.
func durStats(durs []time.Duration) (mean, median, p90, max float64) {
	if len(durs) == 0 {
		return 0, 0, 0, 0
	}
	ms := make([]float64, len(durs))
	var sum float64
	for i, d := range durs {
		v := float64(d.Microseconds()) / 1000.0
		ms[i] = v
		sum += v
	}
	sort.Float64s(ms)
	mean = sum / float64(len(ms))
	median = percentile(ms, 0.5)
	p90 = percentile(ms, 0.9)
	max = ms[len(ms)-1]
	return
}

func percentile(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	if len(sorted) == 1 {
		return sorted[0]
	}
	idx := p * float64(len(sorted)-1)
	lo := int(math.Floor(idx))
	hi := int(math.Ceil(idx))
	if lo == hi {
		return sorted[lo]
	}
	frac := idx - float64(lo)
	return sorted[lo]*(1-frac) + sorted[hi]*frac
}
