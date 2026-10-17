package blackhole

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"runtime"
	"strconv"
	"sync"
	"time"
)

const OpeningBookVersion = 1

// bookSyncDefaultInterval is how often the builder fsyncs the book and progress
// files when batched durability is in effect (the default). Records are still
// pushed to the OS page cache after every write, so a clean process exit (e.g. a
// spot-preemption SIGTERM that ends in os.Exit) and any concurrent gsutil read
// see all data. Only an OS crash or power loss can lose work, bounded by this
// interval, and the progress journal simply recomputes it on resume.
const bookSyncDefaultInterval = 5 * time.Second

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
	Cells      [CellCount]int8 `json:"cells"`
	UseWinLoss bool            `json:"use_win_loss"`
}

type OpeningBookStats struct {
	Filename         string
	ProgressFilename string
	Existing         int
	ExistingProgress int
	Written          int
	ProgressWritten  int
}

type OpeningBookObserver interface {
	OpeningBookLoaded(stats OpeningBookStats)
	OpeningBookPositionStarted(event BookSearchEvent)
	OpeningBookChildStarted(event BookSearchEvent)
	OpeningBookChildFinished(event BookSearchEvent)
	OpeningBookProgressWritten(entry BookProgressEntry, stats OpeningBookStats)
	OpeningBookEntryWritten(entry BookEntry, stats OpeningBookStats)
}

type OpeningBookOptions struct {
	Observer    OpeningBookObserver
	ParallelPly int
	Workers     int

	// SyncEveryRecord forces an fsync after every book entry and progress record
	// (the original behavior). When false (default), fsyncs are batched on
	// SyncInterval; see bookSyncDefaultInterval for the rationale.
	SyncEveryRecord bool
	// SyncInterval is the batched fsync cadence used when SyncEveryRecord is
	// false. Zero selects bookSyncDefaultInterval.
	SyncInterval time.Duration
}

type BookSearchEvent struct {
	Hash         string
	Ply          int8
	Line         []int8
	Move         int8
	MoveCount    int
	Score        int
	FromProgress bool
	Duration     time.Duration
}

type OpeningBook struct {
	entries map[uint64]BookEntry
}

type openingBookBuilder struct {
	filename        string
	progressName    string
	useWinLoss      bool
	maxPly          int
	entries         map[uint64]BookEntry
	progress        map[uint64][]BookProgressEntry
	file            *os.File
	writer          *bufio.Writer
	encoder         *json.Encoder
	progressFile    *os.File
	progressWriter  *bufio.Writer
	progressEncoder *json.Encoder
	stats           OpeningBookStats
	observer        OpeningBookObserver
	parallelPly     int
	workers         int
	syncEveryRecord bool
	syncInterval    time.Duration
	pendingSync     bool
	lastSync        time.Time
	mu              sync.Mutex
}

type BookProgressEntry struct {
	Version    int             `json:"version"`
	ParentHash string          `json:"parent_hash"`
	Ply        int8            `json:"ply"`
	Move       int8            `json:"move"`
	Score      int             `json:"score"`
	Cells      [CellCount]int8 `json:"cells"`
	UseWinLoss bool            `json:"use_win_loss"`
}

type bookFrontierJob struct {
	board *MutableBoard
	line  []int8
}

func LoadOpeningBook(filename string, useWinLoss bool) (*OpeningBook, error) {
	entries, _, err := loadOpeningBook(filename, useWinLoss)
	if err != nil {
		return nil, err
	}
	return &OpeningBook{entries: entries}, nil
}

func (b *OpeningBook) Lookup(board *MutableBoard) (BookEntry, bool) {
	if b == nil {
		return BookEntry{}, false
	}
	entry, ok := b.entries[board.CanonicalHash()]
	if !ok {
		return BookEntry{}, false
	}
	transformed, ok := transformBookEntryForBoard(entry, board)
	return transformed, ok
}

func (b *OpeningBook) Len() int {
	if b == nil {
		return 0
	}
	return len(b.entries)
}

func BuildOpeningBook(b *MutableBoard, maxPly int, filename string, useWinLoss bool) (BookEntry, OpeningBookStats, error) {
	return BuildOpeningBookWithObserver(b, maxPly, filename, useWinLoss, nil)
}

func BuildOpeningBookWithObserver(b *MutableBoard, maxPly int, filename string, useWinLoss bool, observer OpeningBookObserver) (BookEntry, OpeningBookStats, error) {
	return BuildOpeningBookWithOptions(b, maxPly, filename, useWinLoss, OpeningBookOptions{Observer: observer})
}

func BuildOpeningBookWithOptions(b *MutableBoard, maxPly int, filename string, useWinLoss bool, options OpeningBookOptions) (BookEntry, OpeningBookStats, error) {
	if maxPly < int(b.Filled()) {
		return BookEntry{}, OpeningBookStats{}, fmt.Errorf("book depth %d is shallower than board ply %d", maxPly, b.Filled())
	}

	entries, existing, err := loadOpeningBook(filename, useWinLoss)
	if err != nil {
		return BookEntry{}, OpeningBookStats{}, err
	}
	progressName := filename + ".progress.jsonl"
	progress, existingProgress, err := loadBookProgress(progressName, useWinLoss)
	if err != nil {
		return BookEntry{}, OpeningBookStats{}, err
	}

	f, err := os.OpenFile(filename, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0644)
	if err != nil {
		return BookEntry{}, OpeningBookStats{}, err
	}
	progressFile, err := os.OpenFile(progressName, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0644)
	if err != nil {
		f.Close()
		return BookEntry{}, OpeningBookStats{}, err
	}

	builder := &openingBookBuilder{
		filename:        filename,
		progressName:    progressName,
		useWinLoss:      useWinLoss,
		maxPly:          maxPly,
		entries:         entries,
		progress:        progress,
		file:            f,
		writer:          bufio.NewWriterSize(f, 1<<20),
		progressFile:    progressFile,
		progressWriter:  bufio.NewWriterSize(progressFile, 1<<20),
		observer:        options.Observer,
		parallelPly:     options.ParallelPly,
		workers:         options.Workers,
		syncEveryRecord: options.SyncEveryRecord,
		syncInterval:    options.SyncInterval,
		lastSync:        time.Now(),
		stats: OpeningBookStats{
			Filename:         filename,
			ProgressFilename: progressName,
			Existing:         existing,
			ExistingProgress: existingProgress,
		},
	}
	if !builder.syncEveryRecord && builder.syncInterval <= 0 {
		builder.syncInterval = bookSyncDefaultInterval
	}
	builder.encoder = json.NewEncoder(builder.writer)
	builder.progressEncoder = json.NewEncoder(builder.progressWriter)
	if builder.observer != nil {
		builder.observer.OpeningBookLoaded(builder.stats)
	}

	score, err := builder.solveBookPositionWithFrontier(b, nil)
	b.flushNodes()
	if err != nil {
		f.Close()
		progressFile.Close()
		return BookEntry{}, builder.stats, err
	}
	if err := builder.writer.Flush(); err != nil {
		f.Close()
		progressFile.Close()
		return BookEntry{}, builder.stats, err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		progressFile.Close()
		return BookEntry{}, builder.stats, err
	}
	if err := builder.progressWriter.Flush(); err != nil {
		f.Close()
		progressFile.Close()
		return BookEntry{}, builder.stats, err
	}
	if err := progressFile.Sync(); err != nil {
		f.Close()
		progressFile.Close()
		return BookEntry{}, builder.stats, err
	}
	if err := f.Close(); err != nil {
		progressFile.Close()
		return BookEntry{}, builder.stats, err
	}
	if err := progressFile.Close(); err != nil {
		return BookEntry{}, builder.stats, err
	}

	rootHash := b.CanonicalHash()
	root, _ := builder.getEntry(rootHash)
	root.Score = score
	return root, builder.stats, nil
}

func loadBookProgress(filename string, useWinLoss bool) (map[uint64][]BookProgressEntry, int, error) {
	progress := make(map[uint64][]BookProgressEntry)
	f, err := os.Open(filename)
	if err != nil {
		if os.IsNotExist(err) {
			return progress, 0, nil
		}
		return nil, 0, err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 1024), 1<<20)
	count := 0
	for scanner.Scan() {
		var entry BookProgressEntry
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			return nil, count, err
		}
		if entry.Version != OpeningBookVersion || entry.UseWinLoss != useWinLoss {
			continue
		}
		hash, err := strconv.ParseUint(entry.ParentHash, 16, 64)
		if err != nil {
			return nil, count, fmt.Errorf("invalid book progress hash %q: %w", entry.ParentHash, err)
		}
		progress[hash] = append(progress[hash], entry)
		count++
	}
	if err := scanner.Err(); err != nil {
		return nil, count, err
	}
	return progress, count, nil
}

// LoadOpeningBookFromReader parses an opening book from r (JSONL, one BookEntry
// per line). It mirrors LoadOpeningBook but reads from an io.Reader, which is
// needed in environments without a usable filesystem (e.g. WebAssembly).
func LoadOpeningBookFromReader(r io.Reader, useWinLoss bool) (*OpeningBook, error) {
	entries, err := parseOpeningBook(r, useWinLoss)
	if err != nil {
		return nil, err
	}
	return &OpeningBook{entries: entries}, nil
}

func loadOpeningBook(filename string, useWinLoss bool) (map[uint64]BookEntry, int, error) {
	f, err := os.Open(filename)
	if err != nil {
		if os.IsNotExist(err) {
			return make(map[uint64]BookEntry), 0, nil
		}
		return nil, 0, err
	}
	defer f.Close()

	entries, err := parseOpeningBook(f, useWinLoss)
	if err != nil {
		return nil, 0, err
	}
	return entries, len(entries), nil
}

func parseOpeningBook(r io.Reader, useWinLoss bool) (map[uint64]BookEntry, error) {
	entries := make(map[uint64]BookEntry)
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 1024), 1<<20)
	for scanner.Scan() {
		var entry BookEntry
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			return nil, err
		}
		if entry.Version != OpeningBookVersion || entry.UseWinLoss != useWinLoss {
			continue
		}
		hash, err := strconv.ParseUint(entry.Hash, 16, 64)
		if err != nil {
			return nil, fmt.Errorf("invalid book hash %q: %w", entry.Hash, err)
		}
		entries[hash] = entry
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return entries, nil
}

func (b *openingBookBuilder) solveBookPositionWithFrontier(board *MutableBoard, line []int8) (int, error) {
	if err := b.solveFrontierParallel(board, line); err != nil {
		return 0, err
	}
	return b.solveBookPosition(board, line)
}

func (b *openingBookBuilder) solveBookPosition(board *MutableBoard, line []int8) (int, error) {
	if board.IsGameOver() {
		return terminalScore(board, b.useWinLoss), nil
	}

	hash := board.CanonicalHash()
	moves := orderedMoves(board)
	b.notifyPositionStarted(hash, board.Filled(), line, len(moves))
	if existing, ok := b.getEntry(hash); ok {
		if int(board.Filled()) < b.maxPly {
			if len(line) == 0 {
				if err := b.ensureChildrenParallel(board, line); err != nil {
					return 0, err
				}
				return existing.Score, nil
			}
			for _, move := range moves {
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
	bestMove := int8(-1)
	bestScore := -ImpossibleScore - 1
	if !maximizing {
		bestScore = ImpossibleScore + 1
	}

	moveScores := make([]BookMoveScore, 0, len(moves))
	for _, move := range moves {
		var score int
		var err error
		fromProgress := false
		start := time.Now()
		b.notifyChildStarted(hash, board.Filled(), line, move, len(moves))
		if progressScore, ok := b.lookupProgressScore(board, move); ok {
			score = progressScore
			fromProgress = true
		} else {
			board.Play(move)
			if int(board.Filled()) <= b.maxPly {
				score, err = b.solveBookPosition(board, appendLine(line, move))
			} else {
				score, _ = Minimax(board, -ImpossibleScore-1, ImpossibleScore+1, board.NextMove() > 0, b.useWinLoss, &searchState{startTime: time.Now()})
			}
			board.Undo()
			if err != nil {
				return 0, err
			}
		}
		if !fromProgress {
			if err := b.writeProgress(board, move, score); err != nil {
				return 0, err
			}
		}
		b.notifyChildFinished(hash, board.Filled(), line, move, len(moves), score, fromProgress, time.Since(start))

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

func (b *openingBookBuilder) solveFrontierParallel(board *MutableBoard, line []int8) error {
	targetPly := b.parallelPly
	if targetPly <= int(board.Filled()) || targetPly > b.maxPly {
		return nil
	}

	seen := make(map[uint64]struct{})
	jobs := make([]bookFrontierJob, 0)
	b.collectFrontierJobs(board, line, targetPly, seen, &jobs)
	if len(jobs) == 0 {
		return nil
	}

	workers := b.workerCount(len(jobs))
	jobCh := make(chan bookFrontierJob)
	errCh := make(chan error, len(jobs))

	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for job := range jobCh {
				if _, err := b.solveBookPosition(job.board, job.line); err != nil {
					errCh <- err
				}
				job.board.flushNodes()
			}
		}()
	}

	for _, job := range jobs {
		jobCh <- job
	}
	close(jobCh)
	wg.Wait()
	close(errCh)

	for err := range errCh {
		if err != nil {
			return err
		}
	}
	return nil
}

func (b *openingBookBuilder) collectFrontierJobs(board *MutableBoard, line []int8, targetPly int, seen map[uint64]struct{}, jobs *[]bookFrontierJob) {
	if int(board.Filled()) == targetPly {
		hash := board.CanonicalHash()
		if _, exists := seen[hash]; exists {
			return
		}
		seen[hash] = struct{}{}
		if _, exists := b.getEntry(hash); exists {
			return
		}
		*jobs = append(*jobs, bookFrontierJob{
			board: board.Clone(),
			line:  appendLine(nil, line...),
		})
		return
	}

	for _, move := range orderedMoves(board) {
		board.Play(move)
		b.collectFrontierJobs(board, appendLine(line, move), targetPly, seen, jobs)
		board.Undo()
	}
}

func (b *openingBookBuilder) workerCount(jobCount int) int {
	if jobCount <= 0 {
		return 0
	}
	workers := b.workers
	if workers <= 0 {
		workers = runtime.NumCPU()
	}
	if workers > jobCount {
		workers = jobCount
	}
	return workers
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
			defer workerBoard.flushNodes()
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
	if _, exists := b.entries[hash]; exists {
		b.mu.Unlock()
		return nil
	}
	if err := b.encoder.Encode(entry); err != nil {
		b.mu.Unlock()
		return err
	}
	// Flush pushes the record to the OS page cache so readers (gsutil) and a
	// clean process exit see it; the fsync is batched by maybeSyncLocked.
	if err := b.writer.Flush(); err != nil {
		b.mu.Unlock()
		return err
	}
	b.entries[hash] = entry
	b.stats.Written++
	if err := b.maybeSyncLocked(); err != nil {
		b.mu.Unlock()
		return err
	}
	stats := b.stats
	b.mu.Unlock()
	if b.observer != nil {
		b.observer.OpeningBookEntryWritten(entry, stats)
	}
	return nil
}

func (b *openingBookBuilder) lookupProgressScore(board *MutableBoard, move int8) (int, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, entry := range b.progress[board.CanonicalHash()] {
		transformedMove, ok := transformMoveForCells(entry.Cells, entry.Move, board)
		if !ok || transformedMove != move {
			continue
		}
		return entry.Score, true
	}
	return 0, false
}

func (b *openingBookBuilder) writeProgress(board *MutableBoard, move int8, score int) error {
	b.mu.Lock()
	hash := board.CanonicalHash()
	for _, existing := range b.progress[hash] {
		if transformedMove, ok := transformMoveForCells(existing.Cells, existing.Move, board); ok && transformedMove == move {
			b.mu.Unlock()
			return nil
		}
	}
	entry := BookProgressEntry{
		Version:    OpeningBookVersion,
		ParentHash: fmt.Sprintf("%016x", hash),
		Ply:        board.Filled(),
		Move:       move,
		Score:      score,
		Cells:      board.cells,
		UseWinLoss: b.useWinLoss,
	}
	if err := b.progressEncoder.Encode(entry); err != nil {
		b.mu.Unlock()
		return err
	}
	if err := b.progressWriter.Flush(); err != nil {
		b.mu.Unlock()
		return err
	}
	b.progress[hash] = append(b.progress[hash], entry)
	b.stats.ProgressWritten++
	if err := b.maybeSyncLocked(); err != nil {
		b.mu.Unlock()
		return err
	}
	stats := b.stats
	b.mu.Unlock()
	if b.observer != nil {
		b.observer.OpeningBookProgressWritten(entry, stats)
	}
	return nil
}

// maybeSyncLocked fsyncs the book and progress files according to the builder's
// durability policy. It must be called while holding b.mu, right after a record
// has been flushed to the OS page cache. With SyncEveryRecord it fsyncs every
// call (original behavior); otherwise it fsyncs at most once per syncInterval.
func (b *openingBookBuilder) maybeSyncLocked() error {
	b.pendingSync = true
	if b.syncEveryRecord {
		return b.syncLocked()
	}
	if b.syncInterval > 0 && time.Since(b.lastSync) >= b.syncInterval {
		return b.syncLocked()
	}
	return nil
}

// syncLocked fsyncs both files if there is unsynced data. Both buffered writers
// are flushed after every record, so an fsync alone makes the latest records
// durable. Must be called while holding b.mu.
func (b *openingBookBuilder) syncLocked() error {
	if !b.pendingSync {
		return nil
	}
	if err := b.file.Sync(); err != nil {
		return err
	}
	if err := b.progressFile.Sync(); err != nil {
		return err
	}
	b.pendingSync = false
	b.lastSync = time.Now()
	return nil
}

func (b *openingBookBuilder) notifyPositionStarted(hash uint64, ply int8, line []int8, moveCount int) {
	if b.observer == nil {
		return
	}
	b.observer.OpeningBookPositionStarted(BookSearchEvent{
		Hash:      fmt.Sprintf("%016x", hash),
		Ply:       ply,
		Line:      appendLine(nil, line...),
		Move:      -1,
		MoveCount: moveCount,
	})
}

func (b *openingBookBuilder) notifyChildStarted(hash uint64, ply int8, line []int8, move int8, moveCount int) {
	if b.observer == nil {
		return
	}
	b.observer.OpeningBookChildStarted(BookSearchEvent{
		Hash:      fmt.Sprintf("%016x", hash),
		Ply:       ply,
		Line:      appendLine(nil, line...),
		Move:      move,
		MoveCount: moveCount,
	})
}

func (b *openingBookBuilder) notifyChildFinished(hash uint64, ply int8, line []int8, move int8, moveCount int, score int, fromProgress bool, duration time.Duration) {
	if b.observer == nil {
		return
	}
	b.observer.OpeningBookChildFinished(BookSearchEvent{
		Hash:         fmt.Sprintf("%016x", hash),
		Ply:          ply,
		Line:         appendLine(nil, line...),
		Move:         move,
		MoveCount:    moveCount,
		Score:        score,
		FromProgress: fromProgress,
		Duration:     duration,
	})
}

func orderedMoves(b *MutableBoard) []int8 {
	mask := b.Mask()
	moves := make([]int8, 0, CellCount-int(b.Filled()))
	for _, i := range staticMoveOrder {
		if mask&(uint32(1)<<uint(i)) != 0 {
			moves = append(moves, i)
		}
	}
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

func transformBookEntryForBoard(entry BookEntry, board *MutableBoard) (BookEntry, bool) {
	for s := 0; s < SymmetryCount; s++ {
		if !cellsMatchBoardSymmetry(entry.Cells, board, s) {
			continue
		}

		transformed := entry
		transformed.BestMove = inverseSymmetryMove(s, entry.BestMove)
		transformed.Moves = make([]BookMoveScore, len(entry.Moves))
		for i, moveScore := range entry.Moves {
			transformed.Moves[i] = BookMoveScore{
				Move:  inverseSymmetryMove(s, moveScore.Move),
				Score: moveScore.Score,
			}
		}
		return transformed, true
	}
	return BookEntry{}, false
}

func TransformBookEntryForBoard(entry BookEntry, board *MutableBoard) (BookEntry, bool) {
	return transformBookEntryForBoard(entry, board)
}

func TransformBookProgressMoveForBoard(entry BookProgressEntry, board *MutableBoard) (int8, bool) {
	return transformMoveForCells(entry.Cells, entry.Move, board)
}

func entryMatchesBoardSymmetry(entry BookEntry, board *MutableBoard, symmetry int) bool {
	return cellsMatchBoardSymmetry(entry.Cells, board, symmetry)
}

func cellsMatchBoardSymmetry(cells [CellCount]int8, board *MutableBoard, symmetry int) bool {
	for i := int8(0); i < CellCount; i++ {
		if cells[symMaps[symmetry][i]] != board.cells[i] {
			return false
		}
	}
	return true
}

func transformMoveForCells(cells [CellCount]int8, move int8, board *MutableBoard) (int8, bool) {
	for s := 0; s < SymmetryCount; s++ {
		if cellsMatchBoardSymmetry(cells, board, s) {
			return inverseSymmetryMove(s, move), true
		}
	}
	return 0, false
}

func inverseSymmetryMove(symmetry int, move int8) int8 {
	for i := int8(0); i < CellCount; i++ {
		if symMaps[symmetry][i] == move {
			return i
		}
	}
	return move
}

// ScoreMove grades playing mv in the position described by entry (whose move
// scores are P1-perspective margins). regret is the mover-perspective margin
// given up versus the best move (clamped at 0); flip reports that the move
// worsens the game-theoretic result class (win->draw/loss or draw->loss).
// ok is false when mv isn't among the entry's scored moves.
func (entry BookEntry) ScoreMove(mv int8) (regret int, flip bool, ok bool) {
	persp := 1
	if entry.NextMove < 0 {
		persp = -1
	}
	for _, m := range entry.Moves {
		if m.Move != mv {
			continue
		}
		opt, chosen := persp*entry.Score, persp*m.Score
		return max(opt-chosen, 0), sign(chosen) < sign(opt), true
	}
	return 0, false, false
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
