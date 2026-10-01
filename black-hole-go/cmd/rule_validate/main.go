// rule_validate plays a deterministic P1 rule against ALL possible P2 replies
// and reports the worst-case final margin, per opening. It is the Phase-4
// "validate by play" harness for the strategy-compression study: a rule
// validates iff the worst-case margin is >= 1 from every opening.
//
// The rule is a scoring function over hand-crafted features (ported 1:1 from
// the Python feature extractor) — either a built-in heuristic or a decision
// tree exported from sklearn as JSON. P1 plays argmax score (ties: lower cell
// index). The search is exact: memoized min-over-P2 DFS on canonical hashes,
// terminal margins from the verified engine.
//
// Usage:
//
//	rule_validate -rule degree
//	rule_validate -rule tree -tree tree.json [-openings 0,1,2] [-maxfail 5]
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

const cellCount = blackhole.CellCount

// ---- features, ported exactly from scratchpad/features.py ----

var neighbors [cellCount][]int8
var degree [cellCount]int
var orbitID [cellCount]int
var onAxis [cellCount]int

func initTopology() {
	b := blackhole.NewMutableBoard()
	for i := 0; i < cellCount; i++ {
		neighbors[i] = b.GetNeighbors(i)
		degree[i] = len(neighbors[i])
	}
	// D3 orbits: use the 6 symmetry maps via canonical hashing trick is not
	// exposed; recompute orbits from geometry exactly like features.py:
	// orbit = set of images under the 6 maps. We rebuild the maps from
	// barycentric coords (same construction as bary_coord.go / bh_common.py).
	const R = 6
	idx := func(r, c int) int { return r*(r+1)/2 + c }
	type bary [3]int
	toBary := make([]bary, cellCount)
	baryTo := map[bary]int{}
	for r := 0; r < R; r++ {
		for c := 0; c <= r; c++ {
			i := idx(r, c)
			bi := R - 1 - r
			bk := c
			bj := (R - 1) - bi - bk
			toBary[i] = bary{bi, bj, bk}
			baryTo[bary{bi, bj, bk}] = i
		}
	}
	perms := []func(bary) bary{
		func(b bary) bary { return b },
		func(b bary) bary { return bary{b[1], b[2], b[0]} },
		func(b bary) bary { return bary{b[2], b[0], b[1]} },
		func(b bary) bary { return bary{b[0], b[2], b[1]} },
		func(b bary) bary { return bary{b[1], b[0], b[2]} },
		func(b bary) bary { return bary{b[2], b[1], b[0]} },
	}
	var orbits []map[int]bool
	orbitOf := make([]map[int]bool, cellCount)
	for i := 0; i < cellCount; i++ {
		orb := map[int]bool{}
		for _, p := range perms {
			orb[baryTo[p(toBary[i])]] = true
		}
		orbitOf[i] = orb
		if len(orb) < 6 {
			onAxis[i] = 1
		}
	}
	mins := []int{}
	seen := map[int]map[int]bool{}
	for i := 0; i < cellCount; i++ {
		mn := cellCount
		for c := range orbitOf[i] {
			if c < mn {
				mn = c
			}
		}
		if _, ok := seen[mn]; !ok {
			seen[mn] = orbitOf[i]
			mins = append(mins, mn)
		}
	}
	sort.Ints(mins)
	for i := 0; i < cellCount; i++ {
		mn := cellCount
		for c := range orbitOf[i] {
			if c < mn {
				mn = c
			}
		}
		for oi, m := range mins {
			if m == mn {
				orbitID[i] = oi
			}
		}
	}
	_ = orbits
}

const nFeatures = 20

// extract mirrors features.extract(cells, ply, move) — see FEATURE_NAMES there.
func extract(cells *[cellCount]int8, ply int, move int, out *[nFeatures]float64) {
	moverSign := 1
	if ply%2 == 1 {
		moverSign = -1
	}
	value := ply/2 + 1
	nbrs := neighbors[move]

	openCount := func(c int8, extra int, extraCell int) int {
		n := 0
		for _, x := range neighbors[c] {
			if cells[x] == 0 && !(extra == 1 && int(x) == extraCell) {
				n++
			}
		}
		return n
	}

	var openNbrs, nMine, nOpp, sumMine, sumOpp int
	var nOwnComp, sumOwnComp, nOppComp, sumOppComp int
	for _, n := range nbrs {
		v := int(cells[n])
		if v == 0 {
			openNbrs++
			continue
		}
		av := v
		if av < 0 {
			av = -av
		}
		if v*moverSign > 0 {
			nMine++
			sumMine += av
		} else {
			nOpp++
			sumOpp += av
		}
		if openCount(n, 0, 0) == 1 { // its only empty neighbor is `move`
			if v*moverSign > 0 {
				nOwnComp++
				sumOwnComp += av
			} else {
				nOppComp++
				sumOppComp += av
			}
		}
	}
	selfSafe := 0
	if openNbrs == 0 {
		selfSafe = 1
	}

	// largest at-risk token per side, before the move
	bestMy, bestMyCell, bestOpp, bestOppCell := -1, -1, -1, -1
	for c := 0; c < cellCount; c++ {
		v := int(cells[c])
		if v == 0 || openCount(int8(c), 0, 0) == 0 {
			continue
		}
		av := v
		if av < 0 {
			av = -av
		}
		if v*moverSign > 0 {
			// Python max((val, cell)) tie-breaks by HIGHER cell index
			if av > bestMy || (av == bestMy && c > bestMyCell) {
				bestMy, bestMyCell = av, c
			}
		} else {
			if av > bestOpp || (av == bestOpp && c > bestOppCell) {
				bestOpp, bestOppCell = av, c
			}
		}
	}
	adjOppMax, adjMyMax := 0, 0
	for _, n := range nbrs {
		if int(n) == bestOppCell {
			adjOppMax = 1
		}
		if int(n) == bestMyCell {
			adjMyMax = 1
		}
	}

	// at-risk sums AFTER the move (cells + new token at move)
	var myOpenSum, oppOpenSum int
	for c := 0; c < cellCount; c++ {
		v := int(cells[c])
		if c == move {
			v = moverSign * value
		}
		if v == 0 {
			continue
		}
		// open count in "after" position: empties excluding `move`
		open := 0
		for _, x := range neighbors[int8(c)] {
			if cells[x] == 0 && int(x) != move {
				open++
			}
		}
		if open == 0 {
			continue
		}
		av := v
		if av < 0 {
			av = -av
		}
		if v*moverSign > 0 {
			myOpenSum += av
		} else {
			oppOpenSum += av
		}
	}

	out[0] = float64(ply)
	out[1] = float64(value)
	out[2] = float64(degree[move])
	out[3] = float64(orbitID[move])
	out[4] = float64(onAxis[move])
	out[5] = float64(openNbrs)
	out[6] = float64(nMine)
	out[7] = float64(nOpp)
	out[8] = float64(sumMine)
	out[9] = float64(sumOpp)
	out[10] = float64(selfSafe)
	out[11] = float64(nOwnComp)
	out[12] = float64(sumOwnComp)
	out[13] = float64(nOppComp)
	out[14] = float64(sumOppComp)
	out[15] = float64(adjOppMax)
	out[16] = float64(adjMyMax)
	out[17] = float64(myOpenSum)
	out[18] = float64(oppOpenSum)
	out[19] = float64(oppOpenSum - myOpenSum)
}

// ---- rules ----

type rule interface {
	// score returns the desirability of `move`; P1 plays argmax (ties: lower index).
	score(cells *[cellCount]int8, ply int, move int) float64
}

type degreeRule struct{}

func (degreeRule) score(cells *[cellCount]int8, ply int, move int) float64 {
	var f [nFeatures]float64
	extract(cells, ply, move, &f)
	// prefer high degree, then fewer remaining open neighbors (self-safety)
	return f[2]
}

// treeNode is one node of an sklearn tree exported as JSON arrays.
type treeModel struct {
	Feature   []int     `json:"feature"`
	Threshold []float64 `json:"threshold"`
	Left      []int     `json:"left"`
	Right     []int     `json:"right"`
	Proba     []float64 `json:"proba"` // P(acceptable) at node (leaf used)
}

func (t *treeModel) score(cells *[cellCount]int8, ply int, move int) float64 {
	var f [nFeatures]float64
	extract(cells, ply, move, &f)
	n := 0
	for t.Feature[n] >= 0 {
		if f[t.Feature[n]] <= t.Threshold[n] {
			n = t.Left[n]
		} else {
			n = t.Right[n]
		}
	}
	return t.Proba[n]
}

// ---- exhaustive validation ----

type failure struct {
	Line   []int8 `json:"line"`
	Margin int    `json:"margin"`
}

type validator struct {
	r        rule
	memo     map[uint64]int8 // canonical hash (P2-to-move nodes) -> worst margin
	maxFail  int
	failures []failure
	line     []int8
	nodes    uint64
}

// worstP2 returns the minimum final margin over all P2 continuations, with P1
// following the rule. Called with P2 to move.
func (v *validator) worstP2(b *blackhole.MutableBoard) int {
	if b.IsGameOver() {
		return b.Score()
	}
	h := b.CanonicalHash()
	if m, ok := v.memo[h]; ok {
		return int(m)
	}
	v.nodes++
	worst := 1 << 20
	for _, m := range b.EmptyIndices() {
		b.Play(m)
		v.line = append(v.line, m)
		var margin int
		if b.IsGameOver() {
			margin = b.Score()
		} else {
			// P1 to move: rule picks
			mv := v.pick(b)
			b.Play(mv)
			v.line = append(v.line, mv)
			margin = v.worstP2(b)
			b.Undo()
			v.line = v.line[:len(v.line)-1]
		}
		if margin < worst {
			worst = margin
		}
		if margin < 1 && len(v.failures) < v.maxFail {
			v.failures = append(v.failures, failure{Line: append([]int8(nil), v.line...), Margin: margin})
		}
		b.Undo()
		v.line = v.line[:len(v.line)-1]
	}
	v.memo[h] = int8(worst)
	return worst
}

func (v *validator) pick(b *blackhole.MutableBoard) int8 {
	cells := b.Cells()
	ply := int(b.Filled())
	best := int8(-1)
	bestScore := -1e18
	for _, m := range b.EmptyIndices() {
		s := v.r.score(&cells, ply, int(m))
		if s > bestScore {
			bestScore = s
			best = m
		}
	}
	return best
}

func main() {
	ruleName := flag.String("rule", "degree", "degree | tree")
	treePath := flag.String("tree", "", "sklearn tree JSON (for -rule tree)")
	openings := flag.String("openings", "", "comma-separated opening cells (default all 21)")
	maxFail := flag.Int("maxfail", 3, "max failure lines to record per opening")
	flag.Parse()

	initTopology()

	var r rule
	switch *ruleName {
	case "degree":
		r = degreeRule{}
	case "tree":
		data, err := os.ReadFile(*treePath)
		if err != nil {
			panic(err)
		}
		t := &treeModel{}
		if err := json.Unmarshal(data, t); err != nil {
			panic(err)
		}
		r = t
	default:
		panic("unknown rule")
	}

	var opens []int
	if *openings == "" {
		for i := 0; i < cellCount; i++ {
			opens = append(opens, i)
		}
	} else {
		for _, s := range strings.Split(*openings, ",") {
			n, err := strconv.Atoi(strings.TrimSpace(s))
			if err != nil {
				panic(err)
			}
			opens = append(opens, n)
		}
	}

	type result struct {
		Opening  int       `json:"opening"`
		Worst    int       `json:"worst_margin"`
		Nodes    uint64    `json:"p2_nodes"`
		Failures []failure `json:"failures,omitempty"`
	}
	enc := json.NewEncoder(os.Stdout)
	allOK := true
	for _, o := range opens {
		v := &validator{r: r, memo: make(map[uint64]int8, 1<<22), maxFail: *maxFail}
		b := blackhole.NewMutableBoard()
		b.Play(int8(o))
		v.line = append(v.line, int8(o))
		worst := v.worstP2(b)
		if worst < 1 {
			allOK = false
		}
		_ = enc.Encode(result{Opening: o, Worst: worst, Nodes: v.nodes, Failures: v.failures})
	}
	if allOK {
		fmt.Fprintln(os.Stderr, "RULE VALIDATES: worst-case margin >= 1 from every tested opening")
	} else {
		fmt.Fprintln(os.Stderr, "RULE FAILS")
	}
}
