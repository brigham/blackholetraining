// Command arena plays two players against each other over a set of openings,
// both colors per opening, and reports results from player A's perspective.
//
// Player specs are kind[:key=val,...]:
//
//	net[:w=FILE,sims=200,k=1,c=1.6,tanh=1,vscale=8,wdl=0,ms=0]  net-guided PUCT (w empty = embedded net;
//	                                                  ms = wall-clock cap per move, 0 = none;
//	                                                  wdl = MCTSConfig.NetWDLMargin, 0 = off)
//	raw[:w=FILE]                                      argmax of the net's raw policy
//	random                                            uniform random legal move
//	strat[:s=rule,seed=0,bin=FILE]                    a cmd/strat_curve strategy (e.g. RuleBot), via
//	                                                  `strat_curve choose` coprocesses; ';' in s stands
//	                                                  for ',' (bin defaults to strat_curve next to arena)
//	perfect                                           opening book through its last ply, then
//	                                                  the exact solver (expensive at plies 6-8)
//
// Openings are -openings distinct positions (up to symmetry) reached by uniform
// random play to ply -oply; with -oply 0 there is only the root. When the book
// covers the opening ply (and is loaded: -book, or a perfect player), each game
// also reports A's margin relative to the opening's exact value, so against
// `perfect` the mean "vs exact" is minus the points A loses to perfect play.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	bh "github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type player struct {
	spec    string
	kind    string
	net     *bh.AZNet
	sims, k int
	ms      int // wall-clock cap per move (0 = none)
	c       float64
	tanh    bool
	twoscale bool
	vscale  float64
	vscale2 float64
	wdl     float64
	strat   []string        // strat_curve choose command line
	procs   chan *stratProc // idle coprocesses
	book    *bh.OpeningBook
}

func parsePlayer(spec string) (*player, error) {
	kind, rest, _ := strings.Cut(spec, ":")
	p := &player{spec: spec, kind: kind, sims: 200, k: 1, c: 1.6}
	weights := ""
	if rest != "" {
		for _, kv := range strings.Split(rest, ",") {
			key, val, ok := strings.Cut(kv, "=")
			if !ok {
				return nil, fmt.Errorf("%s: bad option %q", spec, kv)
			}
			var err error
			switch key {
			case "w":
				weights = val
			case "sims":
				p.sims, err = strconv.Atoi(val)
			case "k":
				p.k, err = strconv.Atoi(val)
			case "ms":
				p.ms, err = strconv.Atoi(val)
			case "c":
				p.c, err = strconv.ParseFloat(val, 64)
			case "tanh":
				p.tanh = val == "1" || val == "true"
			case "twoscale":
				p.twoscale = val == "1" || val == "true"
			case "vscale":
				p.vscale, err = strconv.ParseFloat(val, 64)
			case "vscale2":
				p.vscale2, err = strconv.ParseFloat(val, 64)
			case "wdl":
				p.wdl, err = strconv.ParseFloat(val, 64)
			case "s":
				p.strat = append(p.strat, "-s", strings.ReplaceAll(val, ";", ","))
			case "seed":
				p.strat = append(p.strat, "-seed", val)
			case "bin":
				weights = val
			default:
				return nil, fmt.Errorf("%s: unknown option %q", spec, key)
			}
			if err != nil {
				return nil, fmt.Errorf("%s: %v", spec, err)
			}
		}
	}
	switch kind {
	case "net", "raw":
		if weights == "" {
			p.net = bh.DefaultNet()
			if p.net == nil {
				return nil, fmt.Errorf("%s: no embedded net", spec)
			}
		} else {
			n, err := bh.LoadNetFile(weights)
			if err != nil {
				return nil, fmt.Errorf("%s: %v", spec, err)
			}
			p.net = n
		}
		if p.wdl > 0 && !p.net.HasWDL() {
			return nil, fmt.Errorf("%s: wdl set but the net has no WDL head", spec)
		}
	case "strat":
		bin := weights
		if bin == "" {
			exe, err := os.Executable()
			if err != nil {
				return nil, fmt.Errorf("%s: %v", spec, err)
			}
			bin = filepath.Join(filepath.Dir(exe), "strat_curve")
		}
		p.strat = append([]string{bin, "choose"}, p.strat...)
		p.procs = make(chan *stratProc, 1024)
		if _, err := p.stratMove(bh.NewMutableBoard()); err != nil { // fail fast on a bad bin or strategy
			return nil, fmt.Errorf("%s: %v", spec, err)
		}
	case "random", "perfect":
	default:
		return nil, fmt.Errorf("%s: unknown player kind %q", spec, kind)
	}
	return p, nil
}

func (p *player) move(b *bh.MutableBoard, rng *rand.Rand) int8 {
	switch p.kind {
	case "random":
		e := b.EmptyIndices()
		return e[rng.Intn(len(e))]
	case "strat":
		mv, err := p.stratMove(b)
		if err != nil {
			panic(fmt.Sprintf("%s: %v", p.spec, err))
		}
		return mv
	case "raw":
		policy, _ := p.net.Forward(b)
		best, bestL := int8(-1), float32(math.Inf(-1))
		for _, mv := range b.EmptyIndices() {
			if policy[mv] > bestL {
				best, bestL = mv, policy[mv]
			}
		}
		return best
	case "perfect":
		if e, ok := p.book.Lookup(b); ok {
			return bestBookMove(e)
		}
		mv, _ := bh.GetBestMove(b.Clone(), false)
		return mv
	default: // net
		res := bh.MCTSSearch(b, bh.MCTSConfig{
			Simulations:   p.sims,
			MaxMillis:     p.ms,
			K:             p.k,
			Exploration:   p.c,
			Net:           p.net,
			NetValueTanh:     p.tanh,
			NetValueTwoScale: p.twoscale,
			NetValueScale:    p.vscale,
			NetValueScale2:   p.vscale2,
			NetWDLMargin:  p.wdl,
			Rng:           rng,
		})
		return res.Move
	}
}

// stratProc is one `strat_curve choose` coprocess.
type stratProc struct {
	in  io.WriteCloser
	out *bufio.Scanner
}

// stratMove asks an idle coprocess (starting one if none is free) for the
// strategy's move. The board's move order is implied by piece values.
func (p *player) stratMove(b *bh.MutableBoard) (int8, error) {
	var sp *stratProc
	select {
	case sp = <-p.procs:
	default:
		cmd := exec.Command(p.strat[0], p.strat[1:]...)
		cmd.Stderr = os.Stderr
		in, err := cmd.StdinPipe()
		if err != nil {
			return -1, err
		}
		out, err := cmd.StdoutPipe()
		if err != nil {
			return -1, err
		}
		if err := cmd.Start(); err != nil {
			return -1, err
		}
		sp = &stratProc{in: in, out: bufio.NewScanner(out)}
	}
	moves := make([]int8, b.Filled())
	for i, v := range b.Cells() {
		switch {
		case v > 0:
			moves[2*(int(v)-1)] = int8(i)
		case v < 0:
			moves[2*(-int(v))-1] = int8(i)
		}
	}
	req, _ := json.Marshal(map[string]any{"moves": moves})
	if _, err := sp.in.Write(append(req, '\n')); err != nil {
		return -1, err
	}
	if !sp.out.Scan() {
		return -1, fmt.Errorf("strat_curve choose exited: %v", sp.out.Err())
	}
	var resp struct{ Move int8 }
	if err := json.Unmarshal(sp.out.Bytes(), &resp); err != nil {
		return -1, err
	}
	p.procs <- sp
	if b.Mask()&(1<<uint(resp.Move)) == 0 {
		return -1, fmt.Errorf("strategy chose occupied cell %d", resp.Move)
	}
	return resp.Move, nil
}

// bestBookMove returns the mover's best move in a (board-oriented) book entry.
func bestBookMove(e bh.BookEntry) int8 {
	persp := 1
	if e.NextMove < 0 {
		persp = -1
	}
	best, bestS := int8(-1), math.MinInt
	for _, m := range e.Moves {
		if s := persp * m.Score; s > bestS {
			best, bestS = m.Move, s
		}
	}
	return best
}

type gameRecord struct {
	Opening   []int8  `json:"opening"`
	AIsP1     bool    `json:"a_is_p1"`
	Moves     []int8  `json:"moves"`
	P1Margin  int     `json:"p1_margin"`
	AMargin   int     `json:"a_margin"`
	ExactA    *int    `json:"exact_a,omitempty"` // opening's exact value, A's perspective
	DurationS float64 `json:"duration_s"`
}

type summary struct {
	A, B          string   `json:"-"`
	Games         int      `json:"games"`
	Wins          int      `json:"wins"`
	Draws         int      `json:"draws"`
	Losses        int      `json:"losses"`
	ScorePct      float64  `json:"score_pct"`
	EloDiff       *float64 `json:"elo_diff"`
	MeanMargin    float64  `json:"mean_margin"`
	ExactGames    int      `json:"exact_games"`
	MeanVsExact   *float64 `json:"mean_vs_exact,omitempty"`
	ResultFlipPct *float64 `json:"result_drop_pct,omitempty"` // games A finished in a worse result class than the opening's exact value
}

func main() {
	aSpec := flag.String("a", "", "player A spec (required)")
	bSpec := flag.String("b", "", "player B spec (required)")
	nOpen := flag.Int("openings", 50, "distinct openings (each played with both colors)")
	oPly := flag.Int("oply", 2, "opening ply (0 = root only)")
	bookPath := flag.String("book", "", "opening book JSONL for exact opening values (loaded automatically for perfect players)")
	workers := flag.Int("workers", runtime.NumCPU(), "parallel games")
	seed := flag.Int64("seed", 7, "rng seed")
	jsonOut := flag.String("json", "", "write summary JSON here")
	gamesOut := flag.String("games", "", "write one JSON record per game here")
	flag.Parse()
	if *aSpec == "" || *bSpec == "" {
		fmt.Fprintln(os.Stderr, "arena: -a and -b are required")
		os.Exit(2)
	}
	a, err := parsePlayer(*aSpec)
	if err != nil {
		fail(err)
	}
	b, err := parsePlayer(*bSpec)
	if err != nil {
		fail(err)
	}

	var book *bh.OpeningBook
	if *bookPath == "" && (a.kind == "perfect" || b.kind == "perfect") {
		*bookPath = "../opening-book/book_v3.jsonl"
	}
	if *bookPath != "" {
		t0 := time.Now()
		book, err = bh.LoadOpeningBook(*bookPath, false)
		if err != nil {
			fail(err)
		}
		fmt.Printf("loaded book (%d entries) in %s\n", book.Len(), time.Since(t0).Round(time.Millisecond))
	}
	a.book, b.book = book, book

	openings := sampleOpenings(*nOpen, *oPly, *seed)
	fmt.Printf("A=%s  B=%s  %d openings at ply %d x 2 colors, %d workers\n", *aSpec, *bSpec, len(openings), *oPly, *workers)

	type job struct {
		idx   int
		line  []int8
		aIsP1 bool
	}
	jobs := make(chan job)
	recs := make([]gameRecord, 2*len(openings))
	var wg sync.WaitGroup
	t0 := time.Now()
	for w := 0; w < *workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				recs[j.idx] = playGame(a, b, j.line, j.aIsP1, book, rand.New(rand.NewSource(*seed+int64(j.idx))))
			}
		}()
	}
	for i, line := range openings {
		jobs <- job{2 * i, line, true}
		jobs <- job{2*i + 1, line, false}
	}
	close(jobs)
	wg.Wait()

	s := summarize(recs)
	fmt.Printf("done in %s\n", time.Since(t0).Round(time.Second))
	fmt.Printf("A: %d-%d-%d (W-D-L)  score %.1f%%", s.Wins, s.Draws, s.Losses, s.ScorePct)
	if s.EloDiff != nil {
		fmt.Printf("  Elo(A-B) %+.0f", *s.EloDiff)
	}
	fmt.Printf("  mean margin %+.2f\n", s.MeanMargin)
	if s.MeanVsExact != nil {
		fmt.Printf("A vs exact opening value: mean %+.3f points, result dropped in %.1f%% of %d games\n",
			*s.MeanVsExact, *s.ResultFlipPct, s.ExactGames)
	}

	if *jsonOut != "" {
		out := map[string]any{
			"config":  map[string]any{"a": *aSpec, "b": *bSpec, "openings": len(openings), "oply": *oPly, "seed": *seed, "book": *bookPath},
			"summary": s,
		}
		buf, _ := json.MarshalIndent(out, "", "  ")
		if err := os.WriteFile(*jsonOut, append(buf, '\n'), 0o644); err != nil {
			fail(err)
		}
	}
	if *gamesOut != "" {
		f, err := os.Create(*gamesOut)
		if err != nil {
			fail(err)
		}
		enc := json.NewEncoder(f)
		for _, r := range recs {
			enc.Encode(r)
		}
		f.Close()
	}
}

func playGame(a, b *player, opening []int8, aIsP1 bool, book *bh.OpeningBook, rng *rand.Rand) gameRecord {
	st := time.Now()
	board := bh.NewMutableBoard()
	for _, m := range opening {
		board.Play(m)
	}
	rec := gameRecord{Opening: opening, AIsP1: aIsP1}
	aSign := 1
	if !aIsP1 {
		aSign = -1
	}
	if e, ok := book.Lookup(board); ok {
		v := aSign * e.Score
		rec.ExactA = &v
	}
	for !board.IsGameOver() {
		p := b
		if (board.NextMove() > 0) == aIsP1 {
			p = a
		}
		mv := p.move(board, rng)
		if mv < 0 {
			fail(fmt.Errorf("%s returned no move", p.spec))
		}
		rec.Moves = append(rec.Moves, mv)
		board.Play(mv)
	}
	rec.P1Margin = board.Score()
	rec.AMargin = aSign * rec.P1Margin
	rec.DurationS = time.Since(st).Seconds()
	return rec
}

func summarize(recs []gameRecord) summary {
	var s summary
	var sumMargin, sumVsExact float64
	drops := 0
	for _, r := range recs {
		s.Games++
		switch {
		case r.AMargin > 0:
			s.Wins++
		case r.AMargin < 0:
			s.Losses++
		default:
			s.Draws++
		}
		sumMargin += float64(r.AMargin)
		if r.ExactA != nil {
			s.ExactGames++
			sumVsExact += float64(r.AMargin - *r.ExactA)
			if sign(r.AMargin) < sign(*r.ExactA) {
				drops++
			}
		}
	}
	if s.Games == 0 {
		return s
	}
	score := (float64(s.Wins) + 0.5*float64(s.Draws)) / float64(s.Games)
	s.ScorePct = 100 * score
	if score > 0 && score < 1 {
		elo := -400 * math.Log10(1/score-1)
		s.EloDiff = &elo
	}
	s.MeanMargin = sumMargin / float64(s.Games)
	if s.ExactGames > 0 {
		m := sumVsExact / float64(s.ExactGames)
		d := 100 * float64(drops) / float64(s.ExactGames)
		s.MeanVsExact, s.ResultFlipPct = &m, &d
	}
	return s
}

// sampleOpenings returns up to n move lines reaching distinct (up to symmetry)
// positions at ply oply by uniform random play.
func sampleOpenings(n, oply int, seed int64) [][]int8 {
	if oply == 0 {
		return [][]int8{{}}
	}
	rng := rand.New(rand.NewSource(seed))
	seen := map[uint64]bool{}
	var out [][]int8
	for tries := 0; len(out) < n && tries < 100*n; tries++ {
		b := bh.NewMutableBoard()
		var line []int8
		for len(line) < oply {
			e := b.EmptyIndices()
			m := e[rng.Intn(len(e))]
			b.Play(m)
			line = append(line, m)
		}
		if h := b.CanonicalHash(); !seen[h] {
			seen[h] = true
			out = append(out, line)
		}
	}
	return out
}

func sign(x int) int {
	switch {
	case x > 0:
		return 1
	case x < 0:
		return -1
	}
	return 0
}

func fail(err error) {
	fmt.Fprintf(os.Stderr, "arena: %v\n", err)
	os.Exit(1)
}
