package blackhole

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math/bits"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

type SearchLimits struct {
	WinSeconds   float64
	DrawSeconds  float64
	LimitSeconds float64
}

type searchState struct {
	startTime time.Time
	limits    SearchLimits
	aborted   bool
}

const ImpossibleScore = ScoreLimit

// Use atomic for global counters to be thread-safe
var Nodes uint64
var NodesAtDepth [CellCount + 1]uint64

// Transposition table effectiveness counters, broken down by depth (ply). Like
// NodesAtDepth, these are written only through atomic adds from flushNodes
// (per-worker locals are accumulated lock-free during the search), so they
// never contend on a hot cache line. Per slot:
//   Probes  - probe attempts (TT reads reached after the game-over check)
//   Hits    - probes whose slot held an entry for this exact position
//   Cutoffs - probes that returned a usable score without further search
//   Stores  - TT writes
// Whole-run totals are derived by summing across depths (see GetTTStats).
var TTAtDepth [CellCount + 1]ttDepthCounters

type NodeType int8

const (
	Exact NodeType = iota
	Alpha
	Beta
)

type TTEntry struct {
	Hash  uint64
	Score int8
	Type  NodeType
	// Depth (b.Filled()) is retained only in the on-disk format for backward
	// compatibility; it is no longer kept in memory or used by the search since
	// replacement became always-replace, so it round-trips through the packed
	// table as 0.
	Depth int8
	// BestMove is the move that produced this entry's score, used purely as a
	// search-ordering hint. It is intentionally not serialized (see
	// writeTTEntry/readTTEntry): on load it is left as the zero value, which the
	// search treats as "no hint" because cell 0's bit may or may not be set.
	// Keeping it out of the on-disk format preserves checkpoint compatibility.
	BestMove int8
}

const TTShardCount = 256

// Each TT entry is packed into a single 64-bit slot (0 = empty), halving memory
// versus a two-word struct. Every access is one naturally-aligned atomic
// load/store, which cannot tear, so the table stays lockless with no need for
// the XOR-validation dance a two-word entry would require.
//
// Layout:
//
//	bits  0..7   Score (int8)
//	bits  8..9   Type
//	bits 10..14  BestMove+1 (0 encodes "no hint", i.e. -1)
//	bits 15..63  tag = hash >> ttIndexBits
//
// The slot index supplies the low ttIndexBits of the hash and the tag supplies
// the rest, so the full 64-bit hash is reconstructed exactly whenever the tag is
// not truncated (ttIndexBits >= 15, i.e. TT_BITS >= 15 — every real config).
// Verification therefore stays exact and the on-disk format is unchanged: save
// rebuilds each entry's hash from its slot, so existing checkpoints remain
// compatible and a run can simply continue with half the TT memory.
const (
	ttTypeShift = 8
	ttMoveShift = 10
	ttTagShift  = 15
)

var TTSize = configuredTTSize()
var ttIndexBits = bits.TrailingZeros64(uint64(TTSize))

// TTCutoffPly controls the maximum ply at which the transposition table is
// probed and populated. For depths >= TTCutoffPly, minimax performs an
// uncached alpha-beta search down to the closed-form leaf solver at ply 15.
const TTCutoffPly = 13
var TT = make([]uint64, TTSize)
var TTShardGeneration [TTShardCount]atomic.Uint64
var TTShardSavedGeneration [TTShardCount]atomic.Uint64

type TTShardSaveStats struct {
	ShardsChecked int
	ShardsSaved   int
	EntriesSaved  int
}

type TTShardStats struct {
	ShardCount  int
	DirtyShards int
	TTSize      int
}

type ttShardMeta struct {
	Version    int `json:"version"`
	TTSize     int `json:"tt_size"`
	ShardCount int `json:"shard_count"`
	BoardRows  int `json:"board_rows"`
	CellCount  int `json:"cell_count"`
}

func configuredTTSize() int {
	bits := DefaultTTBits
	if raw := os.Getenv("TT_BITS"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err == nil && parsed >= 10 && parsed <= 32 {
			bits = parsed
		}
	}
	return 1 << bits
}

// ttLoad atomically reads slot idx and reconstructs its entry. ok is false for
// an empty slot. The hash is rebuilt from the stored tag plus the slot index;
// Depth is not retained in memory (the search no longer uses it) and is left 0.
func ttLoad(idx int) (TTEntry, bool) {
	w := atomic.LoadUint64(&TT[idx])
	if w == 0 {
		return TTEntry{}, false
	}
	return TTEntry{
		Hash:     ((w >> ttTagShift) << ttIndexBits) | uint64(idx),
		Score:    int8(uint8(w)),
		Type:     NodeType(uint8(w>>ttTypeShift) & 0x3),
		BestMove: int8(uint8(w>>ttMoveShift)&0x1f) - 1,
	}, true
}

func ttStore(idx int, e TTEntry) {
	w := uint64(uint8(e.Score)) |
		uint64(uint8(e.Type)&0x3)<<ttTypeShift |
		uint64(uint8(e.BestMove+1)&0x1f)<<ttMoveShift |
		((e.Hash >> ttIndexBits) << ttTagShift)
	atomic.StoreUint64(&TT[idx], w)
}

func ttIndex(hash uint64) int {
	return int(hash % uint64(TTSize))
}

func ttShardForIndex(idx int) int {
	return idx * TTShardCount / TTSize
}

func ttShardRange(shard int) (int, int) {
	start := shard * TTSize / TTShardCount
	end := (shard + 1) * TTSize / TTShardCount
	return start, end
}

func ttShardFilename(dir string, shard int) string {
	return filepath.Join(dir, fmt.Sprintf("shard_%04d.bin", shard))
}

func ttShardMetaForCurrentBuild() ttShardMeta {
	return ttShardMeta{
		Version:    1,
		TTSize:     TTSize,
		ShardCount: TTShardCount,
		BoardRows:  BoardRows,
		CellCount:  CellCount,
	}
}

// nodeFlushInterval controls how often a board's locally accumulated node
// counts are flushed to the global atomic counters. Larger values reduce atomic
// traffic (and cache-line contention between workers) at the cost of the live
// progress report lagging by at most this many nodes per worker.
const nodeFlushInterval = 4096

// flushNodes adds this board's locally accumulated node counts to the global
// counters and resets the locals. Safe to call from the goroutine that owns the
// board; the global adds are atomic.
func (b *MutableBoard) flushNodes() {
	if b.localNodes == 0 {
		return
	}
	atomic.AddUint64(&Nodes, b.localNodes)
	b.localNodes = 0
	for i := range b.localNodesAtDepth {
		if b.localNodesAtDepth[i] != 0 {
			atomic.AddUint64(&NodesAtDepth[i], b.localNodesAtDepth[i])
			b.localNodesAtDepth[i] = 0
		}
	}
	for i := range b.localTTAtDepth {
		c := &b.localTTAtDepth[i]
		if c.Probes == 0 && c.Stores == 0 {
			continue
		}
		g := &TTAtDepth[i]
		if c.Probes != 0 {
			atomic.AddUint64(&g.Probes, c.Probes)
		}
		if c.Hits != 0 {
			atomic.AddUint64(&g.Hits, c.Hits)
		}
		if c.Cutoffs != 0 {
			atomic.AddUint64(&g.Cutoffs, c.Cutoffs)
		}
		if c.Stores != 0 {
			atomic.AddUint64(&g.Stores, c.Stores)
		}
		*c = ttDepthCounters{}
	}
}

const leafInf = 127

func pairVal(c0 int8, s0 int, c1 int8, s1 int) int {
	m := s0
	if s1 < m {
		m = s1
	}
	if nbMask[c0]&(1<<uint(c1)) != 0 {
		m += 10
	}
	return m
}

func triVal(c0 int8, s0 int, c1 int8, s1 int, c2 int8, s2 int) int {
	a01 := int((nbMask[c0] >> uint(c1)) & 1) * 10
	a02 := int((nbMask[c0] >> uint(c2)) & 1) * 10
	a12 := int((nbMask[c1] >> uint(c2)) & 1) * 10
	best := pairVal(c1, s1-a01, c2, s2-a02)
	if v := pairVal(c0, s0-a01, c2, s2-a12); v > best {
		best = v
	}
	if v := pairVal(c0, s0-a02, c1, s1-a12); v > best {
		best = v
	}
	return best
}

func quadVal(cs [4]int8, ss [4]int, alpha int) int {
	best := leafInf
	for i := 0; i < 4; i++ {
		var rc [3]int8
		var rs [3]int
		k := 0
		mask := nbMask[cs[i]]
		for j := 0; j < 4; j++ {
			if j == i {
				continue
			}
			rc[k] = cs[j]
			rs[k] = ss[j] + int((mask>>uint(cs[j]))&1)*9
			k++
		}
		if v := triVal(rc[0], rs[0], rc[1], rs[1], rc[2], rs[2]); v < best {
			best = v
			if best <= alpha {
				return best
			}
		}
	}
	return best
}

func quintVal(cs [5]int8, ss [5]int, alpha, beta int) int {
	best := -leafInf
	for i := 0; i < 5; i++ {
		var rc [4]int8
		var rs [4]int
		k := 0
		mask := nbMask[cs[i]]
		for j := 0; j < 5; j++ {
			if j == i {
				continue
			}
			rc[k] = cs[j]
			rs[k] = ss[j] - int((mask>>uint(cs[j]))&1)*9
			k++
		}
		if v := quadVal(rc, rs, alpha); v > best {
			best = v
			if v > alpha {
				alpha = v
				if alpha >= beta {
					return best
				}
			}
		}
	}
	return best
}

func sextVal(cs [6]int8, ss [6]int, alpha, beta int) int {
	best := leafInf
	for i := 0; i < 6; i++ {
		var rc [5]int8
		var rs [5]int
		k := 0
		mask := nbMask[cs[i]]
		for j := 0; j < 6; j++ {
			if j == i {
				continue
			}
			rc[k] = cs[j]
			rs[k] = ss[j] + int((mask>>uint(cs[j]))&1)*8
			k++
		}
		if v := quintVal(rc, rs, alpha, beta); v < best {
			best = v
			if v < beta {
				beta = v
				if alpha >= beta {
					return best
				}
			}
		}
	}
	return best
}

func Minimax(b *MutableBoard, alpha, beta int, maximizing bool, useWinLoss bool, state *searchState) (int, bool) {
	b.localNodes++
	b.localNodesAtDepth[b.filled]++
	if b.localNodes >= nodeFlushInterval {
		b.flushNodes()
		if state.limits.LimitSeconds > 0 && !state.aborted {
			if time.Since(state.startTime).Seconds() > state.limits.LimitSeconds {
				state.aborted = true
			}
		}
	}
	if state.aborted {
		return 0, true
	}

	if b.filled >= 15 {
		n := CellCount - int(b.filled)
		var cs [6]int8
		var ss [6]int
		m := b.mask
		for i := 0; i < n; i++ {
			c := int8(bits.TrailingZeros32(m))
			m &= m - 1
			cs[i] = c
			s := 0
			for k := int8(0); k < neighborCounts[c]; k++ {
				s -= int(b.cells[neighbors[c][k]])
			}
			ss[i] = s
		}
		leafAlpha := alpha
		leafBeta := beta
		if useWinLoss {
			leafAlpha = -leafInf
			leafBeta = leafInf
		}
		var score int
		switch n {
		case 1:
			score = ss[0]
		case 2:
			score = pairVal(cs[0], ss[0], cs[1], ss[1])
		case 3:
			score = triVal(cs[0], ss[0], cs[1], ss[1], cs[2], ss[2])
		case 4:
			score = quadVal([4]int8{cs[0], cs[1], cs[2], cs[3]}, [4]int{ss[0], ss[1], ss[2], ss[3]}, leafAlpha)
		case 5:
			score = quintVal([5]int8{cs[0], cs[1], cs[2], cs[3], cs[4]}, [5]int{ss[0], ss[1], ss[2], ss[3], ss[4]}, leafAlpha, leafBeta)
		case 6:
			score = sextVal(cs, ss, leafAlpha, leafBeta)
		}
		if useWinLoss {
			if score > 0 {
				return 1, false
			} else if score < 0 {
				return -1, false
			} else {
				return 0, false
			}
		}
		return score, false
	}

	if b.filled >= TTCutoffPly {
		mask := b.Mask()
		if maximizing {
			bestScore := -ImpossibleScore - 1
			for _, i := range staticMoveOrder {
				if mask&(uint32(1)<<uint(i)) == 0 {
					continue
				}
				b.Play(i)
				score, aborted := Minimax(b, alpha, beta, false, useWinLoss, state)
				b.Undo()
				if aborted {
					return 0, true
				}
				if score > bestScore {
					bestScore = score
				}
				if bestScore > alpha {
					alpha = bestScore
					if beta <= alpha {
						break
					}
				}
			}
			return bestScore, false
		} else {
			bestScore := ImpossibleScore + 1
			for _, i := range staticMoveOrder {
				if mask&(uint32(1)<<uint(i)) == 0 {
					continue
				}
				b.Play(i)
				score, aborted := Minimax(b, alpha, beta, true, useWinLoss, state)
				b.Undo()
				if aborted {
					return 0, true
				}
				if score < bestScore {
					bestScore = score
				}
				if bestScore < beta {
					beta = bestScore
					if beta <= alpha {
						break
					}
				}
			}
			return bestScore, false
		}
	}

	hash := b.CanonicalHash()
	idx := ttIndex(hash)

	// Lockless TT read.
	ttCounters := &b.localTTAtDepth[b.filled]
	ttCounters.Probes++
	ttMove := int8(-1)
	if entry, ok := ttLoad(idx); ok && entry.Hash == hash {
		ttCounters.Hits++
		// Only trust the stored move from fail-high (Beta) entries, where it
		// genuinely caused a cutoff. Exact entries return early below, and a
		// fail-low (Alpha) entry's "best" move is just the least-bad of moves
		// that all failed low, so using it as a hint hurts ordering.
		if entry.Type == Beta {
			ttMove = entry.BestMove
		}
		if entry.Type == Exact {
			ttCounters.Cutoffs++
			return int(entry.Score), false
		}
		if entry.Type == Alpha && int(entry.Score) <= alpha {
			ttCounters.Cutoffs++
			return int(entry.Score), false
		}
		if entry.Type == Beta && int(entry.Score) >= beta {
			ttCounters.Cutoffs++
			return int(entry.Score), false
		}
	}

	resScore := 0
	bestMove := int8(-1)
	origAlpha := alpha
	origBeta := beta
	mask := b.Mask()

	// Try the TT's best move before the static order: a verified cutoff here
	// avoids ever building or walking the rest of the move list.
	if maximizing {
		bestScore := -ImpossibleScore - 1
		if ttMove >= 0 && mask&(uint32(1)<<uint(ttMove)) != 0 {
			b.Play(ttMove)
			score, aborted := Minimax(b, alpha, beta, false, useWinLoss, state)
			b.Undo()
			if aborted {
				return 0, true
			}
			bestScore = score
			bestMove = ttMove
			if bestScore > alpha {
				alpha = bestScore
			}
		}
		if beta > alpha {
			for _, i := range staticMoveOrder {
				if i == ttMove || mask&(uint32(1)<<uint(i)) == 0 {
					continue
				}
				b.Play(i)
				score, aborted := Minimax(b, alpha, beta, false, useWinLoss, state)
				b.Undo()
				if aborted {
					return 0, true
				}

				if score > bestScore {
					bestScore = score
					bestMove = i
				}
				if bestScore > alpha {
					alpha = bestScore
				}
				if beta <= alpha {
					break
				}
			}
		}
		resScore = bestScore
	} else {
		bestScore := ImpossibleScore + 1
		if ttMove >= 0 && mask&(uint32(1)<<uint(ttMove)) != 0 {
			b.Play(ttMove)
			score, aborted := Minimax(b, alpha, beta, true, useWinLoss, state)
			b.Undo()
			if aborted {
				return 0, true
			}
			bestScore = score
			bestMove = ttMove
			if bestScore < beta {
				beta = bestScore
			}
		}
		if beta > alpha {
			for _, i := range staticMoveOrder {
				if i == ttMove || mask&(uint32(1)<<uint(i)) == 0 {
					continue
				}
				b.Play(i)
				score, aborted := Minimax(b, alpha, beta, true, useWinLoss, state)
				b.Undo()
				if aborted {
					return 0, true
				}

				if score < bestScore {
					bestScore = score
					bestMove = i
				}
				if bestScore < beta {
					beta = bestScore
				}
				if beta <= alpha {
					break
				}
			}
		}
		resScore = bestScore
	}

	// Lockless TT write with always-replace. With a table this small relative to
	// the game tree, eviction is constant and recency dominates: always-replace
	// roughly halves node count versus depth-preferred replacement, which let a
	// few sticky near-root entries starve the many near-leaf nodes that actually
	// get re-probed. Replacement policy never affects correctness, only which
	// results are cached.
	entryType := Exact
	if resScore <= origAlpha {
		entryType = Alpha
	} else if resScore >= origBeta {
		entryType = Beta
	}
	ttStore(idx, TTEntry{
		Hash:     hash,
		Score:    int8(resScore),
		Depth:    b.Filled(),
		BestMove: bestMove,
		Type:     entryType,
	})
	ttCounters.Stores++
	TTShardGeneration[ttShardForIndex(idx)].Add(1)

	return resScore, false
}

func GetBestMove(b *MutableBoard, useWinLoss bool) (int8, int) {
	move, score, _, _ := GetBestMoveWithLimits(b, useWinLoss, SearchLimits{})
	return move, score
}

// GetBestMoveWithLimits returns the chosen move and its score, plus two flags
// describing how the time-limited search ended:
//
//   - limitAborted: the hard LimitSeconds budget ran out mid-search, so the
//     loop stopped before evaluating every root move. The returned score is
//     not guaranteed optimal (and is the ±(ImpossibleScore+1) sentinel if the
//     very first move was cut off).
//   - earlyCutoff: the search stopped early on a WinSeconds/DrawSeconds cutoff
//     because it had already secured a win or draw. Unlike limitAborted this is
//     intentional and the returned move is trustworthy for play.
//
// Both are false on a complete search.
func GetBestMoveWithLimits(b *MutableBoard, useWinLoss bool, limits SearchLimits) (move int8, score int, limitAborted bool, earlyCutoff bool) {
	defer b.flushNodes()

	alpha := -ImpossibleScore - 1
	beta := ImpossibleScore + 1
	maximizing := b.NextMove() > 0
	mask := b.Mask()

	state := &searchState{
		startTime: time.Now(),
		limits:    limits,
	}

	bestMove := int8(-1)
	// Initialize bestMove to the first legal move we find as a fallback in case we abort immediately
	for _, i := range staticMoveOrder {
		if mask&(uint32(1)<<uint(i)) != 0 {
			bestMove = i
			break
		}
	}

	if maximizing {
		bestScore := -ImpossibleScore - 1
		for _, i := range staticMoveOrder {
			if mask&(uint32(1)<<uint(i)) == 0 {
				continue
			}

			if state.aborted {
				break
			}

			b.Play(i)
			score, aborted := Minimax(b, alpha, beta, false, useWinLoss, state)
			b.Undo()

			if aborted {
				break
			}

			if score > bestScore {
				bestScore = score
				bestMove = i
			}
			if bestScore > alpha {
				alpha = bestScore
			}

			if limits.WinSeconds > 0 || limits.DrawSeconds > 0 {
				elapsed := time.Since(state.startTime).Seconds()
				if limits.WinSeconds > 0 && elapsed > limits.WinSeconds && bestScore > 0 {
					earlyCutoff = true
					break
				}
				if limits.DrawSeconds > 0 && elapsed > limits.DrawSeconds && bestScore >= 0 {
					earlyCutoff = true
					break
				}
			}
		}
		return bestMove, bestScore, state.aborted, earlyCutoff
	} else {
		bestScore := ImpossibleScore + 1
		for _, i := range staticMoveOrder {
			if mask&(uint32(1)<<uint(i)) == 0 {
				continue
			}

			if state.aborted {
				break
			}

			b.Play(i)
			score, aborted := Minimax(b, alpha, beta, true, useWinLoss, state)
			b.Undo()

			if aborted {
				break
			}

			if score < bestScore {
				bestScore = score
				bestMove = i
			}
			if bestScore < beta {
				beta = bestScore
			}

			if limits.WinSeconds > 0 || limits.DrawSeconds > 0 {
				elapsed := time.Since(state.startTime).Seconds()
				if limits.WinSeconds > 0 && elapsed > limits.WinSeconds && bestScore < 0 {
					earlyCutoff = true
					break
				}
				if limits.DrawSeconds > 0 && elapsed > limits.DrawSeconds && bestScore <= 0 {
					earlyCutoff = true
					break
				}
			}
		}
		return bestMove, bestScore, state.aborted, earlyCutoff
	}
}

// MoveScore pairs a legal move (cell index) with its exact perfect-play score.
type MoveScore struct {
	Move  int8
	Score int
}

// EvaluateMoves returns the exact perfect-play score of every legal move from b.
// Scores follow the same convention as GetBestMove/Minimax: absolute and
// P1-positive (positive favors player 1, negative favors player 2, 0 is a draw).
//
// Unlike GetBestMove, it searches each root child with a FULL alpha/beta window
// (no narrowing across siblings), so every move's value is exact rather than a
// bound from a cutoff. The shared global transposition table is left intact
// between siblings, which warms it across the (heavily overlapping) subtrees and
// amortizes the cost of evaluating all moves.
func EvaluateMoves(b *MutableBoard, useWinLoss bool) []MoveScore {
	defer b.flushNodes()

	// The child position is moved by the opponent of the side to move here.
	childMaximizing := !(b.NextMove() > 0)
	mask := b.Mask()

	out := make([]MoveScore, 0, CellCount)
	for _, i := range staticMoveOrder {
		if mask&(uint32(1)<<uint(i)) == 0 {
			continue
		}
		b.Play(i)
		score, _ := Minimax(b, -ImpossibleScore-1, ImpossibleScore+1, childMaximizing, useWinLoss, &searchState{startTime: time.Now()})
		b.Undo()
		out = append(out, MoveScore{Move: i, Score: score})
	}
	return out
}

// ParallelSolve solves the game from the current board state using all available CPUs
func ParallelSolve(b *MutableBoard, useWinLoss bool) (int8, int) {
	numCPUs := runtime.NumCPU()
	fmt.Printf("Starting 2-Level Parallel Solve with %d workers...\n", numCPUs)

	type movePair struct {
		m1, m2 int8
	}
	type job struct {
		hash   uint64
		m1, m2 int8
	}
	type hashResult struct {
		hash  uint64
		score int
	}

	uniqueJobs := make(map[uint64]job)
	pairToHash := make(map[movePair]uint64)

	allM1 := b.EmptyIndices()
	for _, m1 := range allM1 {
		b.Play(m1)
		allM2 := b.EmptyIndices()
		for _, m2 := range allM2 {
			b.Play(m2)
			h := b.CanonicalHash()
			pairToHash[movePair{m1, m2}] = h
			if _, exists := uniqueJobs[h]; !exists {
				uniqueJobs[h] = job{h, m1, m2}
			}
			b.Undo()
		}
		b.Undo()
	}

	fmt.Printf("Job decomposition: %d pairs -> %d unique states\n", len(pairToHash), len(uniqueJobs))

	jobsChan := make(chan job, len(uniqueJobs))
	resultsChan := make(chan hashResult, len(uniqueJobs))
	var wg sync.WaitGroup

	for i := 0; i < numCPUs; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			workerBoard := b.Clone()
			defer workerBoard.flushNodes()
			for j := range jobsChan {
				workerBoard.Play(j.m1)
				workerBoard.Play(j.m2)
				score, _ := Minimax(workerBoard, -ImpossibleScore-1, ImpossibleScore+1, workerBoard.NextMove() > 0, useWinLoss, &searchState{startTime: time.Now()})
				resultsChan <- hashResult{j.hash, score}
				workerBoard.Undo()
				workerBoard.Undo()
			}
		}()
	}

	for _, j := range uniqueJobs {
		jobsChan <- j
	}
	close(jobsChan)

	go func() {
		wg.Wait()
		close(resultsChan)
	}()

	hashToScore := make(map[uint64]int)
	for res := range resultsChan {
		hashToScore[res.hash] = res.score
	}

	// Aggregate results
	bestMove := int8(-1)
	bestScore := -ImpossibleScore - 1
	maximizing := b.NextMove() > 0

	if maximizing {
		for _, m1 := range allM1 {
			b.Play(m1)
			allM2 := b.EmptyIndices()
			minScoreForM1 := ImpossibleScore + 1
			for _, m2 := range allM2 {
				h := pairToHash[movePair{m1, m2}]
				score := hashToScore[h]
				if score < minScoreForM1 {
					minScoreForM1 = score
				}
			}
			b.Undo()

			if minScoreForM1 > bestScore {
				bestScore = minScoreForM1
				bestMove = m1
			}
		}
	} else {
		bestScore = ImpossibleScore + 1
		for _, m1 := range allM1 {
			b.Play(m1)
			allM2 := b.EmptyIndices()
			maxScoreForM1 := -ImpossibleScore - 1
			for _, m2 := range allM2 {
				h := pairToHash[movePair{m1, m2}]
				score := hashToScore[h]
				if score > maxScoreForM1 {
					maxScoreForM1 = score
				}
			}
			b.Undo()

			if maxScoreForM1 < bestScore {
				bestScore = maxScoreForM1
				bestMove = m1
			}
		}
	}

	return bestMove, bestScore
}

func ClearTT() {
	for i := range TT {
		TT[i] = 0
	}
	for i := range TTShardGeneration {
		TTShardGeneration[i].Store(0)
		TTShardSavedGeneration[i].Store(0)
	}
}

func SaveDirtyTTShards(dir string) (TTShardSaveStats, error) {
	if err := writeTTShardMeta(dir); err != nil {
		return TTShardSaveStats{}, err
	}

	stats := TTShardSaveStats{ShardsChecked: TTShardCount}
	for shard := 0; shard < TTShardCount; shard++ {
		generation := TTShardGeneration[shard].Load()
		if generation == TTShardSavedGeneration[shard].Load() {
			continue
		}

		entries, clean, err := saveTTShardAtGeneration(dir, shard, generation)
		if err != nil {
			return stats, err
		}
		stats.ShardsSaved++
		stats.EntriesSaved += entries
		if clean {
			TTShardSavedGeneration[shard].Store(generation)
		}
	}
	return stats, nil
}

func SaveAllTTShards(dir string) (TTShardSaveStats, error) {
	if err := writeTTShardMeta(dir); err != nil {
		return TTShardSaveStats{}, err
	}

	stats := TTShardSaveStats{ShardsChecked: TTShardCount}
	for shard := 0; shard < TTShardCount; shard++ {
		generation := TTShardGeneration[shard].Load()
		entries, clean, err := saveTTShardAtGeneration(dir, shard, generation)
		if err != nil {
			return stats, err
		}
		stats.ShardsSaved++
		stats.EntriesSaved += entries
		if clean {
			TTShardSavedGeneration[shard].Store(generation)
		}
	}
	return stats, nil
}

func GetTTShardStats() TTShardStats {
	stats := TTShardStats{
		ShardCount: TTShardCount,
		TTSize:     TTSize,
	}
	for shard := 0; shard < TTShardCount; shard++ {
		if TTShardGeneration[shard].Load() != TTShardSavedGeneration[shard].Load() {
			stats.DirtyShards++
		}
	}
	return stats
}

func saveTTShardAtGeneration(dir string, shard int, generation uint64) (int, bool, error) {
	if shard < 0 || shard >= TTShardCount {
		return 0, false, fmt.Errorf("invalid TT shard %d", shard)
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		return 0, false, err
	}

	// No locks: ttLoad reads each slot atomically. A concurrent search write may
	// land in or out of this snapshot, which is fine for a resumable checkpoint,
	// and crucially the save no longer stalls every worker.
	filename := ttShardFilename(dir, shard)
	tmpName := filename + ".tmp"
	f, err := os.Create(tmpName)
	if err != nil {
		return 0, false, err
	}
	bw := bufio.NewWriterSize(f, 1<<20)

	start, end := ttShardRange(shard)
	entries := 0
	for i := start; i < end; i++ {
		entry, ok := ttLoad(i)
		if !ok {
			continue
		}
		entries++
		if err := writeTTEntry(bw, i, entry); err != nil {
			f.Close()
			return entries, false, err
		}
	}
	if err := bw.Flush(); err != nil {
		f.Close()
		return entries, false, err
	}
	if err := f.Close(); err != nil {
		return entries, false, err
	}
	if err := os.Rename(tmpName, filename); err != nil {
		return entries, false, err
	}
	return entries, TTShardGeneration[shard].Load() == generation, nil
}

func LoadTTShards(dir string) error {
	if _, err := os.Stat(dir); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if err := validateTTShardMeta(dir); err != nil {
		return err
	}

	// Loading happens before any search starts, so no synchronization is needed.
	for shard := 0; shard < TTShardCount; shard++ {
		loaded, err := loadTTShard(dir, shard)
		if err != nil {
			return err
		}
		if loaded > 0 {
			TTShardGeneration[shard].Store(1)
			TTShardSavedGeneration[shard].Store(1)
		}
	}
	return nil
}

func loadTTShard(dir string, shard int) (int, error) {
	filename := ttShardFilename(dir, shard)
	f, err := os.Open(filename)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	defer f.Close()

	br := bufio.NewReaderSize(f, 1<<20)
	loaded := 0
	for {
		i, entry, err := readTTEntry(br)
		if err != nil {
			if err == io.EOF {
				break
			}
			return loaded, fmt.Errorf("failed reading %s: %w", filename, err)
		}
		if i >= TTSize {
			return loaded, fmt.Errorf("TT shard entry index %d exceeds TT size %d", i, TTSize)
		}
		if ttShardForIndex(i) != shard {
			return loaded, fmt.Errorf("TT shard %d contains out-of-range entry index %d", shard, i)
		}
		ttStore(i, entry)
		loaded++
	}
	return loaded, nil
}

func writeTTShardMeta(dir string) error {
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(ttShardMetaForCurrentBuild(), "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "meta.json"), append(data, '\n'), 0644)
}

func validateTTShardMeta(dir string) error {
	data, err := os.ReadFile(filepath.Join(dir, "meta.json"))
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	var meta ttShardMeta
	if err := json.Unmarshal(data, &meta); err != nil {
		return err
	}
	expected := ttShardMetaForCurrentBuild()
	if meta.TTSize != expected.TTSize || meta.ShardCount != expected.ShardCount || meta.BoardRows != expected.BoardRows || meta.CellCount != expected.CellCount {
		return fmt.Errorf("TT shard metadata mismatch: got %+v, want %+v", meta, expected)
	}
	return nil
}

func SaveTT(filename string) error {
	tmpName := filename + ".tmp"
	f, err := os.Create(tmpName)
	if err != nil {
		return err
	}

	bw := bufio.NewWriterSize(f, 1<<20) // 1MB buffer

	for i := range TT {
		if entry, ok := ttLoad(i); ok {
			if err := writeTTEntry(bw, i, entry); err != nil {
				f.Close()
				return err
			}
		}
	}
	if err := bw.Flush(); err != nil {
		f.Close()
		return err
	}
	f.Close()
	return os.Rename(tmpName, filename)
}

func LoadTT(filename string) error {
	f, err := os.Open(filename)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	defer f.Close()

	br := bufio.NewReaderSize(f, 1<<20) // 1MB buffer

	for {
		i, entry, err := readTTEntry(br)
		if err != nil {
			if err == io.EOF {
				break
			}
			return err
		}
		if i >= TTSize {
			return fmt.Errorf("TT entry index %d exceeds TT size %d", i, TTSize)
		}
		ttStore(i, entry)
		TTShardGeneration[ttShardForIndex(i)].Store(1)
		TTShardSavedGeneration[ttShardForIndex(i)].Store(1)
	}
	return nil
}

func writeTTEntry(w io.Writer, idx int, entry TTEntry) error {
	if idx < 0 || idx > int(^uint32(0)) {
		return fmt.Errorf("TT index %d does not fit on disk", idx)
	}
	if err := binary.Write(w, binary.LittleEndian, uint32(idx)); err != nil {
		return err
	}
	if err := binary.Write(w, binary.LittleEndian, entry.Hash); err != nil {
		return err
	}
	if err := binary.Write(w, binary.LittleEndian, entry.Score); err != nil {
		return err
	}
	if err := binary.Write(w, binary.LittleEndian, entry.Type); err != nil {
		return err
	}
	return binary.Write(w, binary.LittleEndian, entry.Depth)
}

func readTTEntry(r io.Reader) (int, TTEntry, error) {
	var i uint32
	if err := binary.Read(r, binary.LittleEndian, &i); err != nil {
		return 0, TTEntry{}, err
	}

	var entry TTEntry
	if err := binary.Read(r, binary.LittleEndian, &entry.Hash); err != nil {
		return int(i), TTEntry{}, fmt.Errorf("failed to read hash for index %d: %w", i, err)
	}
	if err := binary.Read(r, binary.LittleEndian, &entry.Score); err != nil {
		return int(i), TTEntry{}, fmt.Errorf("failed to read score for index %d: %w", i, err)
	}
	if err := binary.Read(r, binary.LittleEndian, &entry.Type); err != nil {
		return int(i), TTEntry{}, fmt.Errorf("failed to read type for index %d: %w", i, err)
	}
	if err := binary.Read(r, binary.LittleEndian, &entry.Depth); err != nil {
		return int(i), TTEntry{}, fmt.Errorf("failed to read depth for index %d: %w", i, err)
	}
	// BestMove is not persisted; mark loaded entries as having no ordering hint.
	entry.BestMove = -1
	return int(i), entry, nil
}

func ResetStats() {
	atomic.StoreUint64(&Nodes, 0)
	for i := range NodesAtDepth {
		atomic.StoreUint64(&NodesAtDepth[i], 0)
	}
	for i := range TTAtDepth {
		atomic.StoreUint64(&TTAtDepth[i].Probes, 0)
		atomic.StoreUint64(&TTAtDepth[i].Hits, 0)
		atomic.StoreUint64(&TTAtDepth[i].Cutoffs, 0)
		atomic.StoreUint64(&TTAtDepth[i].Stores, 0)
	}
}

func GetStats() (uint64, [CellCount + 1]uint64) {
	var nAtD [CellCount + 1]uint64
	for i := range nAtD {
		nAtD[i] = atomic.LoadUint64(&NodesAtDepth[i])
	}
	return atomic.LoadUint64(&Nodes), nAtD
}

// TTStats is a snapshot of the transposition-table effectiveness counters.
type TTStats struct {
	Probes  uint64
	Hits    uint64
	Cutoffs uint64
	Stores  uint64
}

// HitRate returns Hits/Probes (0 when there have been no probes).
func (s TTStats) HitRate() float64 {
	if s.Probes == 0 {
		return 0
	}
	return float64(s.Hits) / float64(s.Probes)
}

// CutoffRate returns Cutoffs/Probes (0 when there have been no probes).
func (s TTStats) CutoffRate() float64 {
	if s.Probes == 0 {
		return 0
	}
	return float64(s.Cutoffs) / float64(s.Probes)
}

// TTDepthStats pairs a ply with its TT counters.
type TTDepthStats struct {
	Depth int
	TTStats
}

// GetTTStats returns a whole-run snapshot of the TT counters, summed across all
// depths. Counts already flushed from per-worker locals are reflected; in-flight
// locals (at most one nodeFlushInterval's worth per worker) are not, which is
// fine for reporting.
func GetTTStats() TTStats {
	var total TTStats
	for i := range TTAtDepth {
		total.Probes += atomic.LoadUint64(&TTAtDepth[i].Probes)
		total.Hits += atomic.LoadUint64(&TTAtDepth[i].Hits)
		total.Cutoffs += atomic.LoadUint64(&TTAtDepth[i].Cutoffs)
		total.Stores += atomic.LoadUint64(&TTAtDepth[i].Stores)
	}
	return total
}

// GetTTStatsByDepth returns a snapshot of the TT counters for every ply that has
// recorded at least one probe, ordered by depth. The same lock-free caveat as
// GetTTStats applies.
func GetTTStatsByDepth() []TTDepthStats {
	out := make([]TTDepthStats, 0, len(TTAtDepth))
	for i := range TTAtDepth {
		s := TTStats{
			Probes:  atomic.LoadUint64(&TTAtDepth[i].Probes),
			Hits:    atomic.LoadUint64(&TTAtDepth[i].Hits),
			Cutoffs: atomic.LoadUint64(&TTAtDepth[i].Cutoffs),
			Stores:  atomic.LoadUint64(&TTAtDepth[i].Stores),
		}
		if s.Probes == 0 {
			continue
		}
		out = append(out, TTDepthStats{Depth: i, TTStats: s})
	}
	return out
}
