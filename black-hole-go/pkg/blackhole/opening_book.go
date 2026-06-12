package blackhole

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math/bits"
	"os"
	"runtime"
	"sort"
	"strconv"
	"sync"
)

const OpeningBookVersion = 1

type BookMoveScore struct {
	Move  int8 `json:"move"`
	Score int  `json:"score"`
}

type BookEntry struct {
	Version    int             `json:"version"`
	Hash       string          `json:"hash"`
	Ply        int8            `json:"ply"`
	NextMove   int8            `json:"next_move"`
	Score      int             `json:"score"`
	BestMove   int8            `json:"best_move"`
	Moves      []BookMoveScore `json:"moves"`
	Line       []int8          `json:"line,omitempty"`
	Cells      [21]int8        `json:"cells"`
	UseWinLoss bool            `json:"use_win_loss"`
}

type OpeningBookStats struct {
	Filename string
	Existing int
	Written  int
}

type openingBookBuilder struct {
	filename   string
	useWinLoss bool
	maxPly     int
	entries    map[uint64]BookEntry
	file       *os.File
	writer     *bufio.Writer
	encoder    *json.Encoder
	stats      OpeningBookStats
	mu         sync.Mutex
}

func BuildOpeningBook(b *MutableBoard, maxPly int, filename string, useWinLoss bool) (BookEntry, OpeningBookStats, error) {
	if maxPly < int(b.Filled()) {
		return BookEntry{}, OpeningBookStats{}, fmt.Errorf("book depth %d is shallower than board ply %d", maxPly, b.Filled())
	}

	entries, existing, err := loadOpeningBook(filename, useWinLoss)
	if err != nil {
		return BookEntry{}, OpeningBookStats{}, err
	}

	f, err := os.OpenFile(filename, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0644)
	if err != nil {
		return BookEntry{}, OpeningBookStats{}, err
	}

	builder := &openingBookBuilder{
		filename:   filename,
		useWinLoss: useWinLoss,
		maxPly:     maxPly,
		entries:    entries,
		file:       f,
		writer:     bufio.NewWriterSize(f, 1<<20),
		stats: OpeningBookStats{
			Filename: filename,
			Existing: existing,
		},
	}
	builder.encoder = json.NewEncoder(builder.writer)

	score, err := builder.solveBookPosition(b, nil)
	if err != nil {
		f.Close()
		return BookEntry{}, builder.stats, err
	}
	if err := builder.writer.Flush(); err != nil {
		f.Close()
		return BookEntry{}, builder.stats, err
	}
	if err := f.Close(); err != nil {
		return BookEntry{}, builder.stats, err
	}

	rootHash := b.CanonicalHash()
	root, _ := builder.getEntry(rootHash)
	root.Score = score
	return root, builder.stats, nil
}

func loadOpeningBook(filename string, useWinLoss bool) (map[uint64]BookEntry, int, error) {
	entries := make(map[uint64]BookEntry)
	f, err := os.Open(filename)
	if err != nil {
		if os.IsNotExist(err) {
			return entries, 0, nil
		}
		return nil, 0, err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 1024), 1<<20)
	for scanner.Scan() {
		var entry BookEntry
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			return nil, 0, err
		}
		if entry.Version != OpeningBookVersion || entry.UseWinLoss != useWinLoss {
			continue
		}
		hash, err := strconv.ParseUint(entry.Hash, 16, 64)
		if err != nil {
			return nil, 0, fmt.Errorf("invalid book hash %q: %w", entry.Hash, err)
		}
		entries[hash] = entry
	}
	if err := scanner.Err(); err != nil {
		return nil, 0, err
	}
	return entries, len(entries), nil
}

func (b *openingBookBuilder) solveBookPosition(board *MutableBoard, line []int8) (int, error) {
	if board.IsGameOver() {
		return terminalScore(board, b.useWinLoss), nil
	}

	hash := board.CanonicalHash()
	if existing, ok := b.getEntry(hash); ok {
		if int(board.Filled()) < b.maxPly {
			if len(line) == 0 {
				if err := b.ensureChildrenParallel(board, line); err != nil {
					return 0, err
				}
				return existing.Score, nil
			}
			for _, move := range orderedMoves(board) {
				board.Play(move)
				if int(board.Filled()) <= b.maxPly {
					if _, err := b.solveBookPosition(board, appendLine(line, move)); err != nil {
						board.Undo()
						return 0, err
					}
				}
				board.Undo()
			}
		}
		return existing.Score, nil
	}

	maximizing := board.NextMove() > 0
	moves := orderedMoves(board)
	if len(line) == 0 && int(board.Filled()) < b.maxPly {
		return b.solveBookPositionParallel(board, line, hash, moves, maximizing)
	}

	bestMove := int8(-1)
	bestScore := -ImpossibleScore - 1
	if !maximizing {
		bestScore = ImpossibleScore + 1
	}

	moveScores := make([]BookMoveScore, 0, len(moves))
	for _, move := range moves {
		board.Play(move)
		var score int
		var err error
		if int(board.Filled()) <= b.maxPly {
			score, err = b.solveBookPosition(board, appendLine(line, move))
		} else {
			score = Minimax(board, -ImpossibleScore-1, ImpossibleScore+1, board.NextMove() > 0, b.useWinLoss)
		}
		board.Undo()
		if err != nil {
			return 0, err
		}

		moveScores = append(moveScores, BookMoveScore{Move: move, Score: score})
		if maximizing {
			if score > bestScore {
				bestScore = score
				bestMove = move
			}
		} else if score < bestScore {
			bestScore = score
			bestMove = move
		}
	}

	entry := BookEntry{
		Version:    OpeningBookVersion,
		Hash:       fmt.Sprintf("%016x", hash),
		Ply:        board.Filled(),
		NextMove:   board.NextMove(),
		Score:      bestScore,
		BestMove:   bestMove,
		Moves:      moveScores,
		Line:       appendLine(nil, line...),
		Cells:      board.cells,
		UseWinLoss: b.useWinLoss,
	}
	if err := b.writeEntry(hash, entry); err != nil {
		return 0, err
	}
	return bestScore, nil
}

func (b *openingBookBuilder) solveBookPositionParallel(board *MutableBoard, line []int8, hash uint64, moves []int8, maximizing bool) (int, error) {
	type job struct {
		index int
		move  int8
	}
	type result struct {
		index int
		move  int8
		score int
		err   error
	}

	workers := runtime.NumCPU()
	if workers > len(moves) {
		workers = len(moves)
	}
	jobs := make(chan job, len(moves))
	results := make(chan result, len(moves))

	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			workerBoard := board.Clone()
			for j := range jobs {
				workerBoard.Play(j.move)
				var score int
				var err error
				if int(workerBoard.Filled()) <= b.maxPly {
					score, err = b.solveBookPosition(workerBoard, appendLine(line, j.move))
				} else {
					score = Minimax(workerBoard, -ImpossibleScore-1, ImpossibleScore+1, workerBoard.NextMove() > 0, b.useWinLoss)
				}
				workerBoard.Undo()
				results <- result{index: j.index, move: j.move, score: score, err: err}
			}
		}()
	}

	for i, move := range moves {
		jobs <- job{index: i, move: move}
	}
	close(jobs)

	go func() {
		wg.Wait()
		close(results)
	}()

	moveScores := make([]BookMoveScore, len(moves))
	bestMove := int8(-1)
	bestScore := -ImpossibleScore - 1
	if !maximizing {
		bestScore = ImpossibleScore + 1
	}

	var firstErr error
	for res := range results {
		if res.err != nil {
			if firstErr == nil {
				firstErr = res.err
			}
			continue
		}
		moveScores[res.index] = BookMoveScore{Move: res.move, Score: res.score}
		if maximizing {
			if res.score > bestScore {
				bestScore = res.score
				bestMove = res.move
			}
		} else if res.score < bestScore {
			bestScore = res.score
			bestMove = res.move
		}
	}
	if firstErr != nil {
		return 0, firstErr
	}

	entry := BookEntry{
		Version:    OpeningBookVersion,
		Hash:       fmt.Sprintf("%016x", hash),
		Ply:        board.Filled(),
		NextMove:   board.NextMove(),
		Score:      bestScore,
		BestMove:   bestMove,
		Moves:      moveScores,
		Line:       appendLine(nil, line...),
		Cells:      board.cells,
		UseWinLoss: b.useWinLoss,
	}
	if err := b.writeEntry(hash, entry); err != nil {
		return 0, err
	}
	return bestScore, nil
}

func (b *openingBookBuilder) ensureChildrenParallel(board *MutableBoard, line []int8) error {
	moves := orderedMoves(board)
	workers := runtime.NumCPU()
	if workers > len(moves) {
		workers = len(moves)
	}

	jobs := make(chan int8, len(moves))
	errs := make(chan error, len(moves))
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			workerBoard := board.Clone()
			for move := range jobs {
				workerBoard.Play(move)
				if int(workerBoard.Filled()) <= b.maxPly {
					_, err := b.solveBookPosition(workerBoard, appendLine(line, move))
					errs <- err
				}
				workerBoard.Undo()
			}
		}()
	}

	for _, move := range moves {
		jobs <- move
	}
	close(jobs)

	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

func (b *openingBookBuilder) getEntry(hash uint64) (BookEntry, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	entry, ok := b.entries[hash]
	return entry, ok
}

func (b *openingBookBuilder) writeEntry(hash uint64, entry BookEntry) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if _, exists := b.entries[hash]; exists {
		return nil
	}
	if err := b.encoder.Encode(entry); err != nil {
		return err
	}
	if err := b.writer.Flush(); err != nil {
		return err
	}
	b.entries[hash] = entry
	b.stats.Written++
	return nil
}

func orderedMoves(b *MutableBoard) []int8 {
	moves := make([]int8, 0, 21-b.Filled())
	tempMask := b.Mask()
	for tempMask != 0 {
		i := int8(bits.TrailingZeros32(tempMask))
		moves = append(moves, i)
		tempMask &= ^(1 << i)
	}
	sort.Slice(moves, func(i, j int) bool {
		return neighborCounts[moves[i]] > neighborCounts[moves[j]]
	})
	return moves
}

func terminalScore(b *MutableBoard, useWinLoss bool) int {
	score := b.Score()
	if !useWinLoss {
		return score
	}
	if score > 0 {
		return 1
	}
	if score < 0 {
		return -1
	}
	return 0
}

func appendLine(line []int8, moves ...int8) []int8 {
	next := make([]int8, 0, len(line)+len(moves))
	next = append(next, line...)
	next = append(next, moves...)
	return next
}
