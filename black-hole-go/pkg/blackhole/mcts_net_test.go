package blackhole

import (
	"math"
	"math/bits"
	"math/rand"
	"testing"
	"time"
)

// TestMCTSNetPlaysLegalGame runs a full net-guided self-play game and checks
// every move is legal and the game terminates, exercising the PUCT path,
// net-value leaves, and the exact within-K frontier handoff.
func TestMCTSNetPlaysLegalGame(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	net := DefaultNet()
	if net == nil {
		t.Fatal("DefaultNet() nil")
	}
	cfg := MCTSConfig{
		Simulations: 300,
		K:           12,
		Exploration: 1.6,
		Net:         net,
		Rng:         rand.New(rand.NewSource(7)),
	}
	b := NewMutableBoard()
	for !b.IsGameOver() {
		res := MCTSSearch(b, cfg)
		if res.Move < 0 {
			t.Fatalf("no move at ply %d", b.Filled())
		}
		// Move must be an empty cell.
		if b.Mask()&(1<<uint(res.Move)) == 0 {
			t.Fatalf("illegal move %d at ply %d (occupied)", res.Move, b.Filled())
		}
		b.Play(res.Move)
	}
	if b.Filled() != CellCount-1 {
		t.Fatalf("game ended with filled=%d, want %d", b.Filled(), CellCount-1)
	}
}

// TestMCTSNetVisitCounts checks the search reports a root visit distribution
// (the self-play policy target) that is well-formed and consistent with sims,
// both with and without Dirichlet exploration noise.
func TestMCTSNetVisitCounts(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	net := DefaultNet()
	if net == nil {
		t.Fatal("DefaultNet() nil")
	}
	for _, alpha := range []float64{0, 0.5} {
		b := NewMutableBoard()
		cfg := MCTSConfig{Simulations: 120, K: 12, Exploration: 1.6, Net: net,
			DirichletAlpha: alpha, Rng: rand.New(rand.NewSource(42))}
		res := MCTSSearch(b, cfg)
		if len(res.Moves) == 0 || len(res.Moves) != len(res.Visits) {
			t.Fatalf("alpha=%v: bad Moves/Visits shape (%d,%d)", alpha, len(res.Moves), len(res.Visits))
		}
		sum, argmax, bestV := 0, int8(-1), -1
		for j, v := range res.Visits {
			if v < 0 {
				t.Fatalf("alpha=%v: negative visits", alpha)
			}
			sum += v
			if v > bestV {
				bestV, argmax = v, res.Moves[j]
			}
		}
		// Each simulation adds one root-child visit (minus root's own expansion).
		if sum < res.Simulations-2 || sum > res.Simulations {
			t.Fatalf("alpha=%v: visit sum %d not ~ sims %d", alpha, sum, res.Simulations)
		}
		// The most-visited move must be a legal (empty) cell.
		if b.Mask()&(1<<uint(argmax)) == 0 {
			t.Fatalf("alpha=%v: most-visited move %d is occupied", alpha, argmax)
		}
	}
}

// TestMCTSNetProvesEndgame checks that from a within-K position the net search
// returns the exact solver's answer (proven), matching plain GetBestMove.
func TestMCTSNetProvesEndgame(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	net := DefaultNet()
	if net == nil {
		t.Fatal("DefaultNet() nil")
	}
	// Play random moves until few enough cells remain to be within the frontier.
	rng := rand.New(rand.NewSource(3))
	b := NewMutableBoard()
	for bits.OnesCount32(b.Mask()) > 11 && !b.IsGameOver() {
		empties := b.EmptyIndices()
		b.Play(empties[rng.Intn(len(empties))])
	}
	wantMove, wantScore := GetBestMove(b, false)

	cfg := MCTSConfig{Simulations: 50, K: 12, Exploration: 1.6, Net: net,
		Rng: rand.New(rand.NewSource(1))}
	res := MCTSSearch(b, cfg)
	if !res.Proven {
		t.Fatalf("within-K net search not proven")
	}
	if res.Move != wantMove {
		t.Fatalf("net move %d != solver move %d", res.Move, wantMove)
	}
	persp := 1.0
	if b.NextMove() < 0 {
		persp = -1.0
	}
	if want := (&MCTSConfig{}).netValue(persp * float64(wantScore)); res.ProvenValue != want {
		t.Fatalf("proven value %.4f != %.4f", res.ProvenValue, want)
	}
}

// TestMCTSMaxMillisRespected checks that MaxMillis bounds wall-clock time to
// roughly the cap, not the cap plus up to 64 simulations' worth of overshoot
// (a frontier solve at K=12 can cost tens of ms, so a 64-sim stride could blow
// the cap by seconds). The bound below is generous enough to never flake in
// CI but tight enough to catch a regression to the old i&63==0 stride.
func TestMCTSMaxMillisRespected(t *testing.T) {
	const maxWall = 2 * time.Second
	run := func(t *testing.T, cfg MCTSConfig) {
		b := NewMutableBoard()
		start := time.Now()
		res := MCTSSearch(b, cfg)
		elapsed := time.Since(start)
		if elapsed > maxWall {
			t.Fatalf("search took %v, want < %v (MaxMillis=%d)", elapsed, maxWall, cfg.MaxMillis)
		}
		if res.Simulations >= cfg.Simulations {
			t.Fatalf("res.Simulations=%d, want well below budget %d (cap should have cut it short)",
				res.Simulations, cfg.Simulations)
		}
	}

	t.Run("plain", func(t *testing.T) {
		run(t, MCTSConfig{
			Simulations: 100000,
			MaxMillis:   50,
			K:           12,
			Rng:         rand.New(rand.NewSource(1)),
		})
	})

	t.Run("net", func(t *testing.T) {
		if BoardRows != 6 {
			t.Skip("net is 6-row only")
		}
		net := DefaultNet()
		if net == nil {
			t.Skip("DefaultNet() nil")
		}
		run(t, MCTSConfig{
			Simulations: 100000,
			MaxMillis:   50,
			K:           12,
			Net:         net,
			Rng:         rand.New(rand.NewSource(1)),
		})
	})
}

// TestMCTSNetMoveSelection checks the final move-selection rule in
// mctsSearchNet: AlphaZero's argmax-over-visits, not argmax-over-Q (the
// latter is a "winner's curse" -- see mctsSearchNet's selection comment).
// Proven children are the one thing allowed to override the visit leader
// with a fewer-visits-but-exact-value move, and that can only happen when
// the leader itself isn't exact, so from the public API the strongest
// checkable invariant is: whenever the root wasn't fully proven, the chosen
// move is the visit-count argmax over res.Moves/res.Visits.
func TestMCTSNetMoveSelection(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	net := DefaultNet()
	if net == nil {
		t.Fatal("DefaultNet() nil")
	}
	rng := rand.New(rand.NewSource(11))
	b := NewMutableBoard()
	// Exercise a handful of positions spread across the game (root, then a
	// few plies deeper via random play), so the assertion isn't just about
	// the opening position.
	for ply := 0; ply < 6 && !b.IsGameOver(); ply++ {
		cfg := MCTSConfig{
			Simulations: 250,
			K:           12,
			Exploration: 1.6,
			Net:         net,
			Rng:         rand.New(rand.NewSource(int64(100 + ply))),
		}
		res := MCTSSearch(b, cfg)
		if res.Move < 0 {
			t.Fatalf("ply %d: no move returned", ply)
		}
		if b.Mask()&(1<<uint(res.Move)) == 0 {
			t.Fatalf("ply %d: chosen move %d is occupied", ply, res.Move)
		}
		if !res.Proven {
			if len(res.Moves) == 0 || len(res.Moves) != len(res.Visits) {
				t.Fatalf("ply %d: bad Moves/Visits shape (%d,%d)", ply, len(res.Moves), len(res.Visits))
			}
			argmax, bestV := int8(-1), -1
			for j, v := range res.Visits {
				if v > bestV {
					bestV, argmax = v, res.Moves[j]
				}
			}
			if res.Move != argmax {
				t.Fatalf("ply %d: chosen move %d != visit-argmax %d (visits=%v, moves=%v)",
					ply, res.Move, argmax, res.Visits, res.Moves)
			}
		}
		// Advance the game with a random legal move (independent of the
		// search's own choice) so later iterations probe different positions.
		empties := b.EmptyIndices()
		b.Play(empties[rng.Intn(len(empties))])
	}
}

// TestMCTSNetTanhPrefersLargerMargin: with the default clipped value map, every
// proven margin beyond AZValueScale saturates at +-1, so search is indifferent
// between a +12 and a +26 win. NetValueTanh keeps exact margins ordered.
func TestMCTSNetTanhPrefersLargerMargin(t *testing.T) {
	net := DefaultNet()
	if net == nil {
		t.Skip("net is 6-row only")
	}
	// Ply 18, P1 to move; exact child margins: 4 -> +6, 12 -> +26, 1 -> +12.
	b, err := BoardFromCells([]int8{-2, 0, -5, -9, 0, 2, 4, -3, -8, 8, 9, 3, 0, -4, 7, 6, 5, 1, -1, -7, -6})
	if err != nil {
		t.Fatal(err)
	}
	res := MCTSSearch(b, MCTSConfig{Simulations: 50, K: 1, Exploration: 1.6, Net: net, NetValueTanh: true})
	if res.Move != 12 || !res.Proven {
		t.Fatalf("tanh: got move %d proven=%v, want proven move 12 (+26)", res.Move, res.Proven)
	}
	if want := math.Tanh(26 / AZValueScale); math.Abs(res.ProvenValue-want) > 1e-12 {
		t.Fatalf("tanh: proven value %v, want %v", res.ProvenValue, want)
	}
	assertProvenVisits(t, res, 12)
}

// TestMCTSNetProvenRootVisits: at the last ply both children are terminal, so
// the root is proven after one visit each. The reported visit distribution
// (self-play's policy target) must mark the optimal move, not split 1/1.
func TestMCTSNetProvenRootVisits(t *testing.T) {
	net := DefaultNet()
	if net == nil {
		t.Skip("net is 6-row only")
	}
	// Ply 19, P2 to move; P2-perspective margins: 12 -> -4, 18 -> -5.
	b, err := BoardFromCells([]int8{3, -3, -5, -7, -2, -8, -6, 9, -4, 8, 7, -1, 0, 10, 4, 2, 6, -9, 0, 5, 1})
	if err != nil {
		t.Fatal(err)
	}
	res := MCTSSearch(b, MCTSConfig{Simulations: 200, K: 1, Exploration: 1.6, Net: net, NetValueTanh: true})
	if res.Move != 12 || !res.Proven {
		t.Fatalf("got move %d proven=%v, want proven move 12", res.Move, res.Proven)
	}
	assertProvenVisits(t, res, 12)
}

func assertProvenVisits(t *testing.T, res MCTSResult, best int8) {
	t.Helper()
	for j, m := range res.Moves {
		if want := map[bool]int{true: 1, false: 0}[m == best]; res.Visits[j] != want {
			t.Fatalf("Visits for move %d = %d, want %d (moves %v visits %v)", m, res.Visits[j], want, res.Moves, res.Visits)
		}
	}
}

// TestAlphaHoleNetPlaysLegalGame: the embedded AlphaHole net parses and drives
// a full legal game under its tanh value map.
func TestAlphaHoleNetPlaysLegalGame(t *testing.T) {
	net := AlphaHoleNet()
	if net == nil {
		t.Skip("net is 6-row only")
	}
	b := NewMutableBoard()
	for !b.IsGameOver() {
		res := MCTSSearch(b, MCTSConfig{Simulations: 100, K: 8, Exploration: 1.6, Net: net, NetValueTanh: true,
			NetValueScale: AlphaHoleValueScale})
		legal := false
		for _, m := range b.EmptyIndices() {
			legal = legal || m == res.Move
		}
		if !legal {
			t.Fatalf("illegal move %d at ply %d", res.Move, b.Filled())
		}
		b.Play(res.Move)
	}
}

// TestMCTSNetWDLMargin: in WDL mode exact values rank by result first (any win
// above any draw above any loss), then by margin, and search still picks the
// largest proven win.
func TestMCTSNetWDLMargin(t *testing.T) {
	if BoardRows != 6 {
		t.Skip("net is 6-row only")
	}
	net, err := LoadNetFile("testdata/aznet_res_golden.bhn") // tiny net with a WDL head
	if err != nil {
		t.Fatal(err)
	}
	cfg := MCTSConfig{NetWDLMargin: 0.2}
	for _, pair := range [][2]float64{{1, 0}, {0, -1}, {1, 26}, {-26, -1}} {
		if lo, hi := cfg.netValue(pair[0]), cfg.netValue(pair[1]); (pair[0] < pair[1]) != (lo < hi) {
			t.Errorf("netValue(%v)=%v vs netValue(%v)=%v out of order", pair[0], lo, pair[1], hi)
		}
	}
	if win, draw := cfg.netValue(1), cfg.netValue(0); win < 0.8 || draw != 0 {
		t.Errorf("netValue(+1)=%v, netValue(0)=%v; want >= 0.8 and 0", win, draw)
	}
	// Ply 18, P1 to move; exact child margins: 4 -> +6, 12 -> +26, 1 -> +12.
	b, err := BoardFromCells([]int8{-2, 0, -5, -9, 0, 2, 4, -3, -8, 8, 9, 3, 0, -4, 7, 6, 5, 1, -1, -7, -6})
	if err != nil {
		t.Fatal(err)
	}
	res := MCTSSearch(b, MCTSConfig{Simulations: 2000, K: 1, Exploration: 1.6, Net: net, NetWDLMargin: 0.2})
	if res.Move != 12 || !res.Proven {
		t.Fatalf("got move %d proven=%v, want proven move 12 (+26)", res.Move, res.Proven)
	}
	if want := 0.8 + 0.2*math.Tanh(26/AZValueScale); math.Abs(res.ProvenValue-want) > 1e-12 {
		t.Fatalf("proven value %v, want %v", res.ProvenValue, want)
	}
	// A full search from the root runs net leaves through the WDL head.
	res = MCTSSearch(NewMutableBoard(), MCTSConfig{Simulations: 100, K: 1, Exploration: 1.6, Net: net,
		NetWDLMargin: 0.2, Rng: rand.New(rand.NewSource(1))})
	if res.Move < 0 || math.IsNaN(res.Value) || math.Abs(res.Value) > 1 {
		t.Fatalf("root search: move %d value %v", res.Move, res.Value)
	}
}
