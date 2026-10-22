package blackhole

// MCTS-Solver prototype for the Black Hole opening.
//
// Idea (see the design discussion): the endgame is cheap to solve exactly, so
// this search only has to make good decisions for the first several plies. It
// runs Monte-Carlo tree search whose leaves bottom out in the EXACT minimax
// solver once few enough cells remain (<= K empties). Because those leaves are
// exact, proven win/loss/draw values propagate up the tree (MCTS-Solver,
// Winands et al.), so with enough budget the search doesn't merely estimate the
// opening -- it proves it. Tree leaves that are still above the K-frontier are
// evaluated by a playout (a cheap random rollout to a terminal by default, or
// with SolveRollout an exact solve at the frontier).
//
// Nothing here is learned; it is pure search + the existing solver. This is the
// prototype whose job is to answer "is the opening strong enough without a
// book?" -- the cmd/mcts_eval harness measures that against the opening book.
//
// Value convention: internally every node stores values from the perspective of
// the player to move AT that node (negamax). A raw solver/terminal score is
// P1-positive; multiplying by the node's `persp` (+1 if P1 to move, -1 if P2)
// converts it to mover perspective. Backup flips sign each level up.

import (
	"math"
	"math/bits"
	"math/rand"
	"sync"
	"time"
)

// MCTSConfig controls a single MCTSSearch call.
type MCTSConfig struct {
	Simulations  int     // playout budget for this move
	MaxMillis    int     // wall-clock cap in ms (0 = no cap); stops early once exceeded
	K            int     // solve exactly once empties <= K (must be >= 1)
	Exploration  float64 // UCT exploration constant c
	UseWinLoss   bool    // solver/eval mode: true -> {-1,0,+1}, false -> exact margin
	ValueScale   float64 // normalizes margins into ~[-1,1] for UCT (ignored for win/loss)
	SolveRollout bool    // rollout leaves above K by random play THEN exact solve (accurate,
	//                     but one solve per simulation). Default false: cheap random playout
	//                     to a terminal. Within-K tree leaves are always solved exactly either way.
	Rng *rand.Rand

	// Net, if non-nil, switches the search to net-guided PUCT (AlphaZero-lite):
	// leaves above the K-frontier are scored by the net's value head instead of
	// a rollout, and expansion is ordered by the net's policy priors. Below the
	// K-frontier the exact solver still takes over, and MCTS-Solver proof
	// propagation is unchanged. Net mode always uses normalized [-1,1] margin
	// values (UseWinLoss/ValueScale/SolveRollout are ignored).
	Net *AZNet

	// DirichletAlpha, when > 0, mixes Dirichlet(alpha) noise into the ROOT priors
	// (net mode only) to force exploration during self-play: the net's blind
	// spots only get corrected if search occasionally tries moves it underrates.
	// DirichletEps is the mixing weight P = (1-eps)*p + eps*noise (default 0.25).
	// Leave both zero for ordinary play.
	DirichletAlpha float64
	DirichletEps   float64

	// NetValueTanh switches how exact margins (terminal and within-K solver
	// leaves) map into the net's [-1,1] value space: tanh(margin/scale) instead
	// of the default clip(margin/scale, -1, 1). The clip saturates at |margin| >=
	// scale, so search can't prefer a +26 win over a +12 one; tanh is strictly
	// monotone. Use it with nets whose value head was trained on tanh targets
	// (AlphaHole); the shipped net was trained on clipped targets.
	NetValueTanh bool
	// NetValueTwoScale enables the two-scale tanh map:
	// 0.8*tanh(m/NetValueScale) + 0.2*tanh(m/NetValueScale2).
	// NetValueScale2 defaults to 12.0 if 0.
	NetValueTwoScale bool
	// NetValueScale is the margin scale for net mode (0 = AZValueScale).
	NetValueScale float64
	// NetValueScale2 is the secondary margin scale for NetValueTwoScale (0 = 12.0).
	NetValueScale2 float64
	// NetWDLMargin > 0 searches on result first, margin second, with a net
	// that has a win/draw/loss head: a net leaf is worth
	// (1-w)*(P(win)-P(loss)) + w*value and an exact margin m is worth
	// (1-w)*sign(m) + w*tanh(m/scale), w = NetWDLMargin. With w small (e.g.
	// 0.2) every exact win outranks every draw, which outranks every loss, and
	// the margin only orders positions with the same result. 0 = off.
	NetWDLMargin float64
}

// netValue maps an exact mover-perspective margin into net value space.
func (cfg *MCTSConfig) netValue(moverMargin float64) float64 {
	scale := cfg.NetValueScale
	if scale == 0 {
		scale = AZValueScale
	}
	if w := cfg.NetWDLMargin; w > 0 {
		sign := 0.0
		if moverMargin > 0 {
			sign = 1
		} else if moverMargin < 0 {
			sign = -1
		}
		return (1-w)*sign + w*math.Tanh(moverMargin/scale)
	}
	if cfg.NetValueTwoScale {
		s2 := cfg.NetValueScale2
		if s2 == 0 {
			s2 = 12.0
		}
		return 0.8*math.Tanh(moverMargin/scale) + 0.2*math.Tanh(moverMargin/s2)
	}
	if cfg.NetValueTanh {
		return math.Tanh(moverMargin / scale)
	}
	return max(-1, min(1, moverMargin/scale))
}

// MCTSResult is the outcome of a search.
type MCTSResult struct {
	Move        int8    // chosen cell
	Value       float64 // estimated value of the chosen move, mover perspective
	Proven      bool    // true if the root position was solved during search
	ProvenValue float64 // mover-perspective proven value (valid when Proven)
	Simulations int     // simulations actually run (may be < budget if root solved)
	NodeCount   int     // tree nodes created

	// Root visit distribution (net path only; nil otherwise). Visits[j] is the
	// visit count of the child for Moves[j] -- the improved policy pi that
	// self-play trains the net toward. Sums to ~Simulations, except when the
	// root is Proven: search stops at the proof, so raw counts reflect only
	// the order children were tried (at the last ply, 1 each), and Visits
	// instead marks the proven-optimal moves with 1 and the rest with 0.
	Moves  []int8
	Visits []int
	// RootValue is the root's mean backed-up value, mover perspective (net
	// path only): search's own estimate of the position, a lower-variance
	// value target than the game outcome z. Exact when Proven.
	RootValue float64
}

type mctsNode struct {
	move      int8        // move from parent that created this node (-1 at root)
	persp     int         // +1 if P1 to move here, -1 if P2
	visits    int         // N
	valueSum  float64     // sum of sim values, this node's mover perspective
	children  []*mctsNode // expanded children (UCT path)
	untried   []int8      // legal moves not yet expanded (UCT path)
	terminal      bool        // game over here
	proven        bool        // exact value known
	provenVal     float64     // mover-perspective value when proven
	hasProvenKid  bool        // at least one child is proven
	bestProvenVal float64     // max(-kid.provenVal) across proven children

	// Net (PUCT) path only. A node is "expanded" once the net has scored it and
	// its priors are known; kids[j] is the child for moves[j] (nil until first
	// selected). moves/priors/kids stay aligned.
	expanded bool
	moves    []int8
	priors   []float64
	kids     []*mctsNode
}

// MCTSSearch runs the search from b (b is not mutated) and returns the chosen move.
func MCTSSearch(b *MutableBoard, cfg MCTSConfig) MCTSResult {
	if cfg.K < 1 {
		cfg.K = 1
	}
	if cfg.Exploration == 0 {
		cfg.Exploration = 1.4
	}
	if cfg.ValueScale == 0 {
		cfg.ValueScale = 1
	}
	if cfg.UseWinLoss {
		cfg.ValueScale = 1
	}
	if cfg.Rng == nil {
		cfg.Rng = rand.New(rand.NewSource(1))
	}

	work := b.Clone()
	res := MCTSResult{NodeCount: 1}
	if cfg.Net != nil {
		return mctsSearchNet(work, &cfg, res)
	}
	root := mctsNewNode(work, -1)

	// A frontier solve can cost tens of ms, so a fixed simulation budget has a
	// wildly variable wall-clock cost (cheap in the far opening, tens of seconds
	// once the tree reaches the K-frontier mid-game). MaxMillis bounds it for
	// real-time play; checked every iteration so overshoot is at most one
	// simulation (worst case one frontier solve) -- time.Since costs tens of ns,
	// negligible next to any simulation's work, so there's no reason to stride.
	start := time.Now()
	for i := 0; i < cfg.Simulations && !root.proven; i++ {
		res.NodeCount += mctsSimulate(work, root, &cfg)
		res.Simulations++
		if cfg.MaxMillis > 0 && time.Since(start) > time.Duration(cfg.MaxMillis)*time.Millisecond {
			break
		}
	}

	res.Proven = root.proven
	res.ProvenValue = root.provenVal

	// Pick the move: prefer the best proven value, else most-visited.
	var best *mctsNode
	var bestKey [2]float64 // {value-to-us, visits}
	for _, c := range root.children {
		valToUs := -mctsChildValue(c, &cfg)
		key := [2]float64{valToUs, float64(c.visits)}
		if best == nil || key[0] > bestKey[0] || (key[0] == bestKey[0] && key[1] > bestKey[1]) {
			best, bestKey = c, key
		}
	}
	if best != nil {
		res.Move = best.move
		res.Value = -mctsChildValue(best, &cfg)
	} else {
		res.Move = -1
	}
	return res
}

// mctsSimulate runs one selection→expansion→evaluation→backup pass. It plays
// moves on `work` while descending and undoes them all before returning. Returns
// the number of new nodes created (0 or 1).
func mctsSimulate(work *MutableBoard, root *mctsNode, cfg *MCTSConfig) int {
	path := []*mctsNode{root}
	node := root
	created := 0

	// SELECTION + EXPANSION
	for {
		if node.terminal || node.proven {
			break
		}
		if len(node.untried) > 0 {
			// Expand one untried move (chosen at random for the prototype).
			j := cfg.Rng.Intn(len(node.untried))
			move := node.untried[j]
			node.untried[j] = node.untried[len(node.untried)-1]
			node.untried = node.untried[:len(node.untried)-1]

			work.Play(move)
			child := mctsNewNode(work, move)
			node.children = append(node.children, child)
			path = append(path, child)
			node = child
			created = 1
			break
		}
		// Fully expanded: descend into the best UCT child.
		child := mctsSelectUCT(node, cfg)
		if child == nil {
			break
		}
		work.Play(child.move)
		path = append(path, child)
		node = child
	}

	// EVALUATION of the leaf `node`.
	var v float64 // leaf-mover perspective
	leafProven := false
	switch {
	case node.terminal:
		v = node.provenVal
		leafProven = true
	case bits.OnesCount32(work.Mask()) <= cfg.K:
		_, score := GetBestMove(work, cfg.UseWinLoss)
		v = float64(node.persp) * float64(score)
		node.proven = true
		node.provenVal = v
		leafProven = true
	default:
		v = float64(node.persp) * mctsRollout(work, cfg)
	}

	// BACKUP (negamax): flip sign each level toward the root.
	cur := v
	for i := len(path) - 1; i >= 0; i-- {
		n := path[i]
		n.visits++
		n.valueSum += cur
		cur = -cur
	}

	// PROOF PROPAGATION: only meaningful when the leaf was exact.
	if leafProven {
		for i := len(path) - 2; i >= 0; i-- {
			mctsProve(path[i], cfg)
			if !path[i].proven {
				break
			}
		}
	}

	// Undo the moves played during this simulation (one per non-root path node).
	for i := 0; i < len(path)-1; i++ {
		work.Undo()
	}
	return created
}

// --- Net-guided PUCT path (AlphaZero-lite) ------------------------------------
//
// Same skeleton as the UCT path, but: leaves above the K-frontier are scored by
// the net's value head (not a rollout), children are ordered by net policy
// priors via PUCT, and all values live in the normalized [-1,1] space
// (MCTSConfig.netValue) so net leaves and exact within-K solver leaves are comparable.
// Below the K-frontier the exact solver still runs and MCTS-Solver proof
// propagation is unchanged.

// netEval runs the net on a leaf: its policy logits and its value in the
// search's value space (see MCTSConfig.NetWDLMargin).
func (cfg *MCTSConfig) netEval(b *MutableBoard) ([CellCount]float32, float64) {
	if w := cfg.NetWDLMargin; w > 0 {
		policy, val, wdl := cfg.Net.ForwardWDL(b)
		return policy, (1-w)*float64(wdl[0]-wdl[2]) + w*float64(val)
	}
	policy, val := cfg.Net.Forward(b)
	return policy, float64(val)
}

type netEvalCacheEntry struct {
	hash   uint64
	policy [CellCount]float32
	val    float64
}

const netCacheSize = 2048
const netCacheMask = netCacheSize - 1

type netEvalCache [netCacheSize]netEvalCacheEntry

var netCachePool = sync.Pool{
	New: func() any {
		return new(netEvalCache)
	},
}

func (cfg *MCTSConfig) netEvalCached(b *MutableBoard, cache *netEvalCache) ([CellCount]float32, float64) {
	h := b.Hash() ^ 0x9e3779b97f4a7c15
	slot := h & netCacheMask
	if cache[slot].hash == h {
		return cache[slot].policy, cache[slot].val
	}
	policy, val := cfg.netEval(b)
	cache[slot] = netEvalCacheEntry{
		hash:   h,
		policy: policy,
		val:    val,
	}
	return policy, val
}

func mctsSearchNet(work *MutableBoard, cfg *MCTSConfig, res MCTSResult) MCTSResult {
	if cfg.NetWDLMargin > 0 && !cfg.Net.HasWDL() {
		panic("blackhole: MCTSConfig.NetWDLMargin set but the net has no WDL head")
	}
	if work.IsGameOver() {
		res.Move = -1
		return res
	}
	persp := 1
	if work.NextMove() < 0 {
		persp = -1
	}
	// Root already within the exact-solve frontier: skip search, solve it.
	if bits.OnesCount32(work.Mask()) <= cfg.K {
		mv, score := GetBestMove(work, false)
		res.Move = mv
		res.Proven = true
		res.ProvenValue = cfg.netValue(float64(persp) * float64(score))
		res.Value = res.ProvenValue
		return res
	}

	root := mctsNewNodeNet(work, -1, cfg)
	cache := netCachePool.Get().(*netEvalCache)
	*cache = netEvalCache{}
	defer netCachePool.Put(cache)

	// For self-play we inject exploration noise into the root priors, which
	// requires the root to be expanded first. Prime it with one net evaluation
	// (counts as the root's first visit), then perturb its priors.
	if cfg.DirichletAlpha > 0 {
		policy, val := cfg.netEval(work)
		mctsInitNet(root, work, policy[:])
		root.visits, root.valueSum = 1, val
		eps := cfg.DirichletEps
		if eps == 0 {
			eps = 0.25
		}
		addDirichletNoise(root, cfg.DirichletAlpha, eps, cfg.Rng)
	}

	// Checked every iteration (not strided): overshoot is at most one simulation
	// (worst case one frontier solve), and time.Since's tens-of-ns cost is
	// negligible next to any simulation's net forward pass or solve.
	start := time.Now()
	for i := 0; i < cfg.Simulations && !root.proven; i++ {
		res.NodeCount += mctsSimulateNet(work, root, cfg, cache)
		res.Simulations++
		if cfg.MaxMillis > 0 && time.Since(start) > time.Duration(cfg.MaxMillis)*time.Millisecond {
			break
		}
	}
	res.Proven = root.proven
	res.ProvenValue = root.provenVal
	switch {
	case root.proven:
		res.RootValue = root.provenVal
	case root.visits > 0:
		res.RootValue = root.valueSum / float64(root.visits)
	}

	// Report the root visit distribution (the improved policy pi for training).
	if len(root.moves) > 0 {
		res.Moves = append(res.Moves, root.moves...)
		res.Visits = make([]int, len(root.moves))
		for j := range root.moves {
			kid := root.kids[j]
			switch {
			case kid == nil:
			case root.proven:
				// mctsProveNet proved the root from all-proven children, and
				// root.provenVal is exactly the best -kid.provenVal.
				if -kid.provenVal == root.provenVal {
					res.Visits[j] = 1
				}
			default:
				res.Visits[j] = kid.visits
			}
		}
	}

	// Pick the move. AlphaZero's rule is argmax over VISIT COUNT, not argmax
	// over mean value Q: PUCT already concentrates visits on the best move, so
	// the visit distribution is a far more robust signal than Q. Children with
	// only a handful of visits have noisy Q, and taking the max Q over many
	// noisy children is optimistically biased -- the "winner's curse" -- which
	// is why more simulations were observed to play WORSE (more low-visit
	// children to be fooled by). Proven values are the one exception: they're
	// exact, not estimates, so a proven child whose exact value-to-us beats the
	// visit leader's overrides it even with fewer visits.
	res.Move = -1
	switch {
	case root.proven:
		// Root solved: play the proven-optimal move. Its value-to-us equals
		// root.provenVal, the max over proven children (see mctsProveNet).
		best := math.Inf(-1)
		for j, mv := range root.moves {
			kid := root.kids[j]
			if kid == nil || !kid.proven {
				continue
			}
			if v := -kid.provenVal; v > best {
				best, res.Move = v, mv
			}
		}
		res.Value = root.provenVal
	default:
		var leader *mctsNode
		for j, mv := range root.moves {
			kid := root.kids[j]
			if kid == nil {
				continue
			}
			if leader == nil || kid.visits > leader.visits ||
				(kid.visits == leader.visits && -mctsChildValue(kid, cfg) > -mctsChildValue(leader, cfg)) {
				leader, res.Move = kid, mv
			}
		}
		if leader != nil {
			res.Value = -mctsChildValue(leader, cfg)
			// An exact proven child beats a (possibly noisy) visit-leader
			// estimate when it's strictly better -- an exact known-better
			// move must not lose just because search visited it less.
			for j, mv := range root.moves {
				kid := root.kids[j]
				if kid == nil || !kid.proven {
					continue
				}
				if v := -kid.provenVal; v > res.Value {
					res.Move, res.Value = mv, v
				}
			}
		}
	}
	return res
}

// mctsNewNodeNet builds a net-path node for the current position of `work`.
// Terminal values are normalized to match net values. Children (moves/priors/
// kids) are filled lazily when the node is first net-expanded.
func mctsNewNodeNet(work *MutableBoard, move int8, cfg *MCTSConfig) *mctsNode {
	n := &mctsNode{move: move, persp: 1}
	if work.NextMove() < 0 {
		n.persp = -1
	}
	if work.IsGameOver() {
		n.terminal = true
		n.proven = true
		n.provenVal = cfg.netValue(float64(n.persp) * mctsScore(work, false))
	}
	return n
}

func mctsSimulateNet(work *MutableBoard, root *mctsNode, cfg *MCTSConfig, cache *netEvalCache) int {
	path := []*mctsNode{root}
	node := root
	created := 0

	// SELECTION: descend by PUCT until a leaf (terminal, within-K, or unexpanded).
	for {
		if node.terminal || node.proven {
			break
		}
		if bits.OnesCount32(work.Mask()) <= cfg.K {
			break
		}
		if !node.expanded {
			break
		}
		j := selectPUCT(node, cfg)
		if j < 0 {
			break
		}
		work.Play(node.moves[j])
		if node.kids[j] == nil {
			node.kids[j] = mctsNewNodeNet(work, node.moves[j], cfg)
			created++
		}
		node = node.kids[j]
		path = append(path, node)
	}

	// EVALUATION.
	var v float64
	leafProven := false
	switch {
	case node.proven:
		// Terminal, already-solved, or proof-propagated: value is exact. Handled
		// first so we never re-expand (and wipe the children of) a proven node
		// that selection descended into.
		v = node.provenVal
		leafProven = true
	case bits.OnesCount32(work.Mask()) <= cfg.K:
		_, score := GetBestMove(work, false)
		v = cfg.netValue(float64(node.persp) * float64(score))
		node.proven = true
		node.provenVal = v
		leafProven = true
	default: // above the frontier: score + expand with the net
		policy, val := cfg.netEvalCached(work, cache)
		mctsInitNet(node, work, policy[:])
		v = val
	}

	// BACKUP (negamax).
	cur := v
	for i := len(path) - 1; i >= 0; i-- {
		n := path[i]
		if n.hasProvenKid && cur < n.bestProvenVal {
			cur = n.bestProvenVal
		}
		n.visits++
		n.valueSum += cur
		cur = -cur
	}

	// PROOF PROPAGATION (only when the leaf was exact).
	if leafProven {
		for i := len(path) - 2; i >= 0; i-- {
			mctsProveNet(path[i])
		}
	}

	for i := 0; i < len(path)-1; i++ {
		work.Undo()
	}
	return created
}

// mctsInitNet records the net's priors for `node`'s legal moves (softmax over
// the policy logits of the empty cells) and prepares its child slots.
func mctsInitNet(node *mctsNode, work *MutableBoard, policy []float32) {
	node.moves = append(node.moves[:0], work.EmptyIndices()...)
	node.priors = make([]float64, len(node.moves))
	maxL := math.Inf(-1)
	for _, m := range node.moves {
		if l := float64(policy[m]); l > maxL {
			maxL = l
		}
	}
	var sum float64
	for i, m := range node.moves {
		e := math.Exp(float64(policy[m]) - maxL)
		node.priors[i] = e
		sum += e
	}
	for i := range node.priors {
		node.priors[i] /= sum
	}
	node.kids = make([]*mctsNode, len(node.moves))
	node.expanded = true
}

// addDirichletNoise perturbs node.priors toward a Dirichlet(alpha) sample:
// P = (1-eps)*P + eps*noise. Used only at the self-play root.
func addDirichletNoise(node *mctsNode, alpha, eps float64, rng *rand.Rand) {
	n := len(node.priors)
	if n == 0 {
		return
	}
	noise := make([]float64, n)
	var sum float64
	for i := range noise {
		g := sampleGamma(rng, alpha)
		noise[i] = g
		sum += g
	}
	if sum == 0 {
		return
	}
	for i := range node.priors {
		node.priors[i] = (1-eps)*node.priors[i] + eps*noise[i]/sum
	}
}

// sampleGamma draws from Gamma(shape=k, scale=1) via Marsaglia-Tsang, with the
// standard boost for k<1. A Dirichlet(alpha) vector is independent Gamma(alpha)
// draws normalized to sum 1.
func sampleGamma(rng *rand.Rand, k float64) float64 {
	if k < 1 {
		u := rng.Float64()
		return sampleGamma(rng, k+1) * math.Pow(u, 1.0/k)
	}
	d := k - 1.0/3.0
	c := 1.0 / math.Sqrt(9*d)
	for {
		x := rng.NormFloat64()
		v := 1 + c*x
		if v <= 0 {
			continue
		}
		v = v * v * v
		u := rng.Float64()
		if u < 1-0.0331*x*x*x*x {
			return d * v
		}
		if math.Log(u) < 0.5*x*x+d*(1-v+math.Log(v)) {
			return d * v
		}
	}
}

// selectPUCT returns the index into node.moves maximizing the PUCT score
// Q + c*P*sqrt(N_parent)/(1+N_child).
//
// 1. Proven-child pruning: already-proven children are skipped during selection,
//    forcing search to explore and solve remaining unproven lines.
// 2. Dynamic FPU: unvisited children use parent-relative Q (parentQ - fpuReduction)
//    rather than optimistic 0 (draw), avoiding blunders in losing positions.
func selectPUCT(node *mctsNode, cfg *MCTSConfig) int {
	sqrtNp := math.Sqrt(float64(node.visits))
	parentQ := 0.0
	if node.visits > 0 {
		parentQ = node.valueSum / float64(node.visits)
	}
	fpuQ := math.Max(-1.0, parentQ-0.2)

	best := -1
	bestU := math.Inf(-1)
	for j := range node.moves {
		kid := node.kids[j]
		if kid != nil && kid.proven {
			continue // skip already-proven children
		}
		q := fpuQ
		n := 0
		if kid != nil && kid.visits > 0 {
			q = -mctsChildValue(kid, cfg) // value to node's mover
			n = kid.visits
		}
		u := q + cfg.Exploration*node.priors[j]*sqrtNp/(1+float64(n))
		if u > bestU {
			bestU, best = u, j
		}
	}
	if best == -1 {
		// All children are proven; pick the best proven child.
		for j := range node.moves {
			kid := node.kids[j]
			if kid != nil && kid.proven {
				if best == -1 || -kid.provenVal > -node.kids[best].provenVal {
					best = j
				}
			}
		}
	}
	return best
}

// mctsProveNet updates proven status and tracks bestProvenVal.
// If all legal moves have proven children, node itself is proved.
func mctsProveNet(node *mctsNode) {
	if node.proven || !node.expanded || len(node.moves) == 0 {
		return
	}
	allProven := true
	best := math.Inf(-1)
	for j := range node.moves {
		kid := node.kids[j]
		if kid == nil || !kid.proven {
			allProven = false
			continue
		}
		if v := -kid.provenVal; v > best {
			best = v
		}
	}
	if best > math.Inf(-1) {
		node.hasProvenKid = true
		node.bestProvenVal = best
	}
	if allProven {
		node.proven, node.provenVal = true, best
	}
}

// mctsNewNode builds a node for the current position of `work`. `move` is the
// move that led here (-1 for the root).
func mctsNewNode(work *MutableBoard, move int8) *mctsNode {
	n := &mctsNode{move: move, persp: 1}
	if work.NextMove() < 0 {
		n.persp = -1
	}
	if work.IsGameOver() {
		n.terminal = true
		n.proven = true
		n.provenVal = float64(n.persp) * mctsScore(work, false) // terminal margin is exact either way
	} else {
		n.untried = append(n.untried, work.EmptyIndices()...)
	}
	return n
}

// mctsScore returns the P1-positive value of a terminal/solvable position.
func mctsScore(work *MutableBoard, useWinLoss bool) float64 {
	s := work.Score()
	if useWinLoss {
		switch {
		case s > 0:
			return 1
		case s < 0:
			return -1
		default:
			return 0
		}
	}
	return float64(s)
}

// mctsRollout estimates the value of a leaf above the K-frontier by playout,
// returning a P1-positive value. Two modes:
//   - default: cheap random playout to a terminal position (no solver call).
//   - SolveRollout: random play down to the K-frontier, then one exact solve.
//
// Either way the moves are undone before returning. (Tree leaves that are
// themselves within K are solved exactly in mctsSimulate, not here.)
func mctsRollout(work *MutableBoard, cfg *MCTSConfig) float64 {
	played := 0
	target := 0
	if cfg.SolveRollout {
		target = cfg.K
	}
	for bits.OnesCount32(work.Mask()) > target && !work.IsGameOver() {
		empties := work.EmptyIndices()
		work.Play(empties[cfg.Rng.Intn(len(empties))])
		played++
	}
	var v float64
	if work.IsGameOver() {
		v = mctsScore(work, cfg.UseWinLoss)
	} else {
		_, score := GetBestMove(work, cfg.UseWinLoss)
		v = float64(score)
	}
	for i := 0; i < played; i++ {
		work.Undo()
	}
	return v
}

// mctsChildValue returns a child's value from ITS OWN mover perspective (proven
// value if known, else the running average). Callers negate it to get the value
// to the parent.
func mctsChildValue(c *mctsNode, cfg *MCTSConfig) float64 {
	if c.proven {
		return c.provenVal
	}
	if c.visits == 0 {
		return 0
	}
	return c.valueSum / float64(c.visits)
}

// mctsSelectUCT returns the child maximizing the UCT score from `node`.
func mctsSelectUCT(node *mctsNode, cfg *MCTSConfig) *mctsNode {
	var best *mctsNode
	bestScore := math.Inf(-1)
	logN := math.Log(float64(node.visits))
	for _, c := range node.children {
		exploit := -mctsChildValue(c, cfg) / cfg.ValueScale // value to `node`'s mover
		var bonus float64
		if !c.proven && c.visits > 0 {
			bonus = cfg.Exploration * math.Sqrt(logN/float64(c.visits))
		}
		score := exploit + bonus
		if score > bestScore {
			best, bestScore = c, score
		}
	}
	return best
}

// mctsProve tries to mark `n` proven from its children (MCTS-Solver rule).
//   - value to n's mover from child c is -c.provenVal;
//   - a proven maximal win among children proves n immediately (win/loss only);
//   - otherwise n is proven once ALL children are expanded and proven, taking
//     the max child value.
func mctsProve(n *mctsNode, cfg *MCTSConfig) {
	if n.proven || len(n.children) == 0 {
		return
	}
	best := math.Inf(-1)
	allProven := true
	for _, c := range n.children {
		if c.proven {
			if v := -c.provenVal; v > best {
				best = v
			}
		} else {
			allProven = false
		}
	}
	if cfg.UseWinLoss && best >= 1 {
		n.proven, n.provenVal = true, best
		return
	}
	if allProven && len(n.untried) == 0 {
		n.proven, n.provenVal = true, best
	}
}
