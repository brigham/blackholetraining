package blackhole

import (
	"bufio"
	"encoding/binary"
	"fmt"
	"io"
	"math/bits"
	"os"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"
)

const ImpossibleScore = 100

// Use atomic for global counters to be thread-safe
var Nodes uint64
var NodesAtDepth [22]uint64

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
}

const TTSize = 1 << 24 // 16M entries
const LockCount = 1024 // Power of 2
var TT = make([]TTEntry, TTSize)
var TTLocks [LockCount]sync.RWMutex

func getLock(hash uint64) *sync.RWMutex {
	return &TTLocks[hash&(LockCount-1)]
}

func Minimax(b *MutableBoard, alpha, beta int, maximizing bool, useWinLoss bool) int {
	atomic.AddUint64(&Nodes, 1)
	atomic.AddUint64(&NodesAtDepth[b.Filled()], 1)

	if b.IsGameOver() {
		score := b.Score()
		if useWinLoss {
			if score > 0 {
				return 1
			} else if score < 0 {
				return -1
			} else {
				return 0
			}
		}
		return score
	}

	hash := b.CanonicalHash()
	idx := hash % TTSize

	// Thread-safe TT Read
	lock := getLock(hash)
	lock.RLock()
	entry := TT[idx]
	if entry.Hash == hash {
		if entry.Type == Exact {
			lock.RUnlock()
			return int(entry.Score)
		}
		if entry.Type == Alpha && int(entry.Score) <= alpha {
			lock.RUnlock()
			return alpha
		}
		if entry.Type == Beta && int(entry.Score) >= beta {
			lock.RUnlock()
			return beta
		}
	}
	lock.RUnlock()

	resScore := 0
	origAlpha := alpha
	mask := b.Mask()

	moves := make([]int8, 0, 21-b.Filled())
	tempMask := mask
	for tempMask != 0 {
		i := int8(bits.TrailingZeros32(tempMask))
		moves = append(moves, i)
		tempMask &= ^(1 << i)
	}

	sort.Slice(moves, func(i, j int) bool {
		return neighborCounts[moves[i]] > neighborCounts[moves[j]]
	})

	if maximizing {
		bestScore := -ImpossibleScore - 1
		for _, i := range moves {
			b.Play(i)
			score := Minimax(b, alpha, beta, false, useWinLoss)
			b.Undo()

			if score > bestScore {
				bestScore = score
			}
			if bestScore > alpha {
				alpha = bestScore
			}
			if beta <= alpha {
				break
			}
		}
		resScore = bestScore
	} else {
		bestScore := ImpossibleScore + 1
		for _, i := range moves {
			b.Play(i)
			score := Minimax(b, alpha, beta, true, useWinLoss)
			b.Undo()

			if score < bestScore {
				bestScore = score
			}
			if bestScore < beta {
				beta = bestScore
			}
			if beta <= alpha {
				break
			}
		}
		resScore = bestScore
	}

	// Thread-safe TT Write
	lock.Lock()
	TT[idx] = TTEntry{
		Hash:  hash,
		Score: int8(resScore),
		Type: func() NodeType {
			if resScore <= origAlpha {
				return Alpha
			} else if resScore >= beta {
				return Beta
			}
			return Exact
		}(),
	}
	lock.Unlock()

	return resScore
}

func GetBestMove(b *MutableBoard, useWinLoss bool) (int8, int) {
	alpha := -ImpossibleScore - 1
	beta := ImpossibleScore + 1
	maximizing := b.NextMove() > 0

	mask := b.Mask()
	moves := make([]int8, 0, 21-b.Filled())
	tempMask := mask
	for tempMask != 0 {
		i := int8(bits.TrailingZeros32(tempMask))
		moves = append(moves, i)
		tempMask &= ^(1 << i)
	}
	sort.Slice(moves, func(i, j int) bool {
		return neighborCounts[moves[i]] > neighborCounts[moves[j]]
	})

	bestMove := int8(-1)
	if maximizing {
		bestScore := -ImpossibleScore - 1
		for _, i := range moves {
			b.Play(i)
			score := Minimax(b, alpha, beta, false, useWinLoss)
			b.Undo()

			if score > bestScore {
				bestScore = score
				bestMove = i
			}
			if bestScore > alpha {
				alpha = bestScore
			}
		}
		return bestMove, bestScore
	} else {
		bestScore := ImpossibleScore + 1
		for _, i := range moves {
			b.Play(i)
			score := Minimax(b, alpha, beta, true, useWinLoss)
			b.Undo()

			if score < bestScore {
				bestScore = score
				bestMove = i
			}
			if bestScore < beta {
				beta = bestScore
			}
		}
		return bestMove, bestScore
	}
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
			for j := range jobsChan {
				workerBoard.Play(j.m1)
				workerBoard.Play(j.m2)
				// P1 played, P2 played. Next is P1turn (maximizing depends on board state)
				// From empty root: P1 played +1, P2 played -1. Next is +2 (maximizing=true)
				score := Minimax(workerBoard, -ImpossibleScore-1, ImpossibleScore+1, workerBoard.NextMove() > 0, useWinLoss)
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
		// If the root is minimizing (should not be for Solve, but for completeness)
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
	for i := range TTLocks {
		TTLocks[i].Lock()
	}
	for i := range TT {
		TT[i] = TTEntry{}
	}
	for i := range TTLocks {
		TTLocks[i].Unlock()
	}
}

func SaveTT(filename string) error {
	tmpName := filename + ".tmp"
	f, err := os.Create(tmpName)
	if err != nil {
		return err
	}

	bw := bufio.NewWriterSize(f, 1<<20) // 1MB buffer

	for i := range TT {
		// No need to lock for save, stale/torn entries will be caught by hash mismatch on load
		if TT[i].Hash != 0 {
			if err := binary.Write(bw, binary.LittleEndian, uint32(i)); err != nil {
				f.Close()
				return err
			}
			if err := binary.Write(bw, binary.LittleEndian, TT[i].Hash); err != nil {
				f.Close()
				return err
			}
			if err := binary.Write(bw, binary.LittleEndian, TT[i].Score); err != nil {
				f.Close()
				return err
			}
			if err := binary.Write(bw, binary.LittleEndian, TT[i].Type); err != nil {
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
		var i uint32
		if err := binary.Read(br, binary.LittleEndian, &i); err != nil {
			if err == io.EOF {
				break
			}
			return err
		}

		var hash uint64
		var score int8
		var nodeType NodeType

		if err := binary.Read(br, binary.LittleEndian, &hash); err != nil {
			return fmt.Errorf("failed to read hash for index %d: %w", i, err)
		}
		if err := binary.Read(br, binary.LittleEndian, &score); err != nil {
			return fmt.Errorf("failed to read score for index %d: %w", i, err)
		}
		if err := binary.Read(br, binary.LittleEndian, &nodeType); err != nil {
			return fmt.Errorf("failed to read type for index %d: %w", i, err)
		}

		TT[i] = TTEntry{
			Hash:  hash,
			Score: score,
			Type:  nodeType,
		}
	}
	return nil
}

func ResetStats() {
	atomic.StoreUint64(&Nodes, 0)
	for i := range NodesAtDepth {
		atomic.StoreUint64(&NodesAtDepth[i], 0)
	}
}

func GetStats() (uint64, [22]uint64) {
	var nAtD [22]uint64
	for i := range nAtD {
		nAtD[i] = atomic.LoadUint64(&NodesAtDepth[i])
	}
	return atomic.LoadUint64(&Nodes), nAtD
}
