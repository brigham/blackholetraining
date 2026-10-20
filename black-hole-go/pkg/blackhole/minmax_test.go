package blackhole

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestTTPersistence(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "test_tt.bin")

	ClearTT()

	// Add some dummy entries at their natural slots (the packed slot reconstructs
	// the hash from the slot index, so entries must live at ttIndex(hash)).
	dummies := []TTEntry{
		{Hash: 12345, Score: 10, Type: Exact},
		{Hash: 67890, Score: -5, Type: Alpha},
		{Hash: 11111, Score: 0, Type: Beta},
	}
	for _, e := range dummies {
		ttStore(ttIndex(e.Hash), e)
	}

	if err := SaveTT(filename); err != nil {
		t.Fatalf("Failed to save TT: %v", err)
	}

	ClearTT()
	if _, ok := ttLoad(ttIndex(dummies[0].Hash)); ok {
		t.Fatal("TT not cleared correctly")
	}

	if err := LoadTT(filename); err != nil {
		t.Fatalf("Failed to load TT: %v", err)
	}

	for _, want := range dummies {
		got, ok := ttLoad(ttIndex(want.Hash))
		if !ok || got.Hash != want.Hash || got.Score != want.Score || got.Type != want.Type {
			t.Errorf("entry for hash %d = %+v (ok=%v), want %+v", want.Hash, got, ok, want)
		}
	}
}

func TestTTShardPersistence(t *testing.T) {
	dir := t.TempDir()

	ClearTT()

	// BestMove is intentionally not persisted; loaded entries round-trip to -1.
	// Depth is no longer retained in memory (the packed slot drops it), so it
	// round-trips to 0. Entries are stored at their natural slot ttIndex(hash),
	// as the search always does, so the packed slot reconstructs the hash exactly.
	entries := make(map[int]TTEntry)
	for _, entry := range []TTEntry{
		{Hash: 12345, Score: 10, Type: Exact, BestMove: -1},
		{Hash: 67890, Score: -5, Type: Alpha, BestMove: -1},
		{Hash: 11111, Score: 0, Type: Beta, BestMove: -1},
	} {
		idx := ttIndex(entry.Hash)
		entries[idx] = entry
		ttStore(idx, entry)
		TTShardGeneration[ttShardForIndex(idx)].Add(1)
	}

	stats, err := SaveDirtyTTShards(dir)
	if err != nil {
		t.Fatalf("SaveDirtyTTShards failed: %v", err)
	}
	if stats.ShardsSaved == 0 {
		t.Fatal("expected at least one saved shard")
	}
	if stats.EntriesSaved != len(entries) {
		t.Fatalf("saved entries = %d, want %d", stats.EntriesSaved, len(entries))
	}

	stats, err = SaveDirtyTTShards(dir)
	if err != nil {
		t.Fatalf("second SaveDirtyTTShards failed: %v", err)
	}
	if stats.ShardsSaved != 0 {
		t.Fatalf("second save wrote %d shards, want 0 dirty shards", stats.ShardsSaved)
	}

	ClearTT()
	if err := LoadTTShards(dir); err != nil {
		t.Fatalf("LoadTTShards failed: %v", err)
	}

	for idx, want := range entries {
		if got, _ := ttLoad(idx); got != want {
			t.Fatalf("TT[%d] = %+v, want %+v", idx, got, want)
		}
	}
}

func TestMinimaxCorrectness(t *testing.T) {
	ClearTT()
	b := NewMutableBoard()

	// Set up a game state with 2 spots left.
	// Hole will be one of the last two.

	for i := int8(0); i < CellCount-2; i++ {
		b.Play(i)
	}

	move, score := GetBestMove(b, false)

	if move != CellCount-2 && move != CellCount-1 {
		t.Errorf("Unexpected best move: %d, expected %d or %d", move, CellCount-2, CellCount-1)
	}

	// Verify that playing this move and then finishing results in 'score'
	b.Play(move)

	if !b.IsGameOver() {
		t.Errorf("Game should be over after %d pieces", GameOverPly)
	}

	finalScore := b.Score()
	if finalScore != score {
		t.Errorf("Search score %d does not match actual final score %d", score, finalScore)
	}
}

func TestMinimaxMatchesRustKnownPosition(t *testing.T) {
	ClearTT()
	b := NewMutableBoard()
	for _, m := range []int8{4, 7, 8, 11, 12, 1} {
		b.Play(m)
	}
	score, _ := Minimax(b, -ImpossibleScore-1, ImpossibleScore+1, false, false, &searchState{startTime: time.Now()})
	if score != -3 {
		t.Fatalf("expected score -3 matching Rust, got %d", score)
	}
}

func TestMinimaxFullWindowStoresExact(t *testing.T) {
	ClearTT()
	b := NewMutableBoard()

	for i := int8(0); i < CellCount-10; i++ {
		b.Play(i)
	}

	score, _ := Minimax(b, -ImpossibleScore-1, ImpossibleScore+1, b.NextMove() > 0, false, &searchState{startTime: time.Now()})
	hash := b.CanonicalHash()
	entry, _ := ttLoad(ttIndex(hash))

	if entry.Hash != hash {
		t.Fatalf("missing TT entry for searched board: got hash %x, want %x", entry.Hash, hash)
	}
	if entry.Type != Exact {
		t.Fatalf("full-window search stored type %v, want Exact", entry.Type)
	}
	if int(entry.Score) != score {
		t.Fatalf("TT score %d, want %d", entry.Score, score)
	}
}

func TestBuildOpeningBookNearTerminal(t *testing.T) {
	ClearTT()
	b := NewMutableBoard()
	for i := int8(0); i < CellCount-2; i++ {
		b.Play(i)
	}

	filename := t.TempDir() + "/book.jsonl"
	entry, stats, err := BuildOpeningBook(b, int(b.Filled()), filename, false)
	if err != nil {
		t.Fatalf("BuildOpeningBook failed: %v", err)
	}

	if stats.Written != 1 {
		t.Fatalf("written entries = %d, want 1", stats.Written)
	}
	if stats.ProgressWritten != 2 {
		t.Fatalf("progress entries = %d, want 2", stats.ProgressWritten)
	}
	if entry.Ply != b.Filled() {
		t.Fatalf("entry ply = %d, want %d", entry.Ply, b.Filled())
	}
	if len(entry.Moves) != 2 {
		t.Fatalf("entry moves = %d, want 2", len(entry.Moves))
	}
	if entry.BestMove != CellCount-2 && entry.BestMove != CellCount-1 {
		t.Fatalf("best move = %d, want %d or %d", entry.BestMove, CellCount-2, CellCount-1)
	}
}

func TestBuildOpeningBookResumesFromProgress(t *testing.T) {
	ClearTT()
	b := NewMutableBoard()
	for i := int8(0); i < CellCount-2; i++ {
		b.Play(i)
	}

	filename := t.TempDir() + "/book.jsonl"
	first, firstStats, err := BuildOpeningBook(b, int(b.Filled()), filename, false)
	if err != nil {
		t.Fatalf("initial BuildOpeningBook failed: %v", err)
	}
	if firstStats.ProgressWritten != 2 {
		t.Fatalf("initial progress entries = %d, want 2", firstStats.ProgressWritten)
	}

	if err := os.Remove(filename); err != nil {
		t.Fatalf("failed to remove book file before resume: %v", err)
	}

	resumed, resumedStats, err := BuildOpeningBook(b, int(b.Filled()), filename, false)
	if err != nil {
		t.Fatalf("resumed BuildOpeningBook failed: %v", err)
	}
	if resumedStats.Existing != 0 {
		t.Fatalf("resumed existing entries = %d, want 0", resumedStats.Existing)
	}
	if resumedStats.ExistingProgress != 2 {
		t.Fatalf("resumed existing progress = %d, want 2", resumedStats.ExistingProgress)
	}
	if resumedStats.Written != 1 {
		t.Fatalf("resumed written entries = %d, want 1", resumedStats.Written)
	}
	if resumedStats.ProgressWritten != 0 {
		t.Fatalf("resumed progress entries = %d, want 0", resumedStats.ProgressWritten)
	}
	if resumed.Score != first.Score || resumed.BestMove != first.BestMove {
		t.Fatalf("resumed entry = score %d move %d, want score %d move %d", resumed.Score, resumed.BestMove, first.Score, first.BestMove)
	}
}

func TestBuildOpeningBookFrontierParallelMatchesSerial(t *testing.T) {
	b := NewMutableBoard()
	for i := int8(0); i < CellCount-3; i++ {
		b.Play(i)
	}
	maxPly := int(b.Filled()) + 1

	ClearTT()
	serialFile := t.TempDir() + "/serial.jsonl"
	serial, _, err := BuildOpeningBookWithOptions(b, maxPly, serialFile, false, OpeningBookOptions{})
	if err != nil {
		t.Fatalf("serial BuildOpeningBook failed: %v", err)
	}

	ClearTT()
	parallelFile := t.TempDir() + "/parallel.jsonl"
	parallel, stats, err := BuildOpeningBookWithOptions(b, maxPly, parallelFile, false, OpeningBookOptions{
		ParallelPly: maxPly,
		Workers:     2,
	})
	if err != nil {
		t.Fatalf("parallel BuildOpeningBook failed: %v", err)
	}
	if stats.Written <= 1 {
		t.Fatalf("parallel written entries = %d, want frontier entries plus root", stats.Written)
	}
	if parallel.Score != serial.Score || parallel.BestMove != serial.BestMove {
		t.Fatalf("parallel entry = score %d move %d, want score %d move %d", parallel.Score, parallel.BestMove, serial.Score, serial.BestMove)
	}
}

func TestOpeningBookLookupTransformsSymmetricMove(t *testing.T) {
	entryBoard := NewMutableBoard()
	entryBoard.Play(0)

	currentBoard := NewMutableBoard()
	currentBoard.Play(int8(CellCount - BoardRows))

	if entryBoard.CanonicalHash() != currentBoard.CanonicalHash() {
		t.Fatal("test setup expected symmetric boards with matching canonical hashes")
	}

	entry := BookEntry{
		Version:    OpeningBookVersion,
		Hash:       "test",
		Ply:        entryBoard.Filled(),
		NextMove:   entryBoard.NextMove(),
		Score:      0,
		BestMove:   1,
		Moves:      []BookMoveScore{{Move: 1, Score: 0}},
		Cells:      entryBoard.cells,
		UseWinLoss: false,
	}
	book := &OpeningBook{
		entries: map[uint64]BookEntry{
			entryBoard.CanonicalHash(): entry,
		},
	}

	got, ok := book.Lookup(currentBoard)
	if !ok {
		t.Fatal("book lookup missed symmetric board")
	}

	expected := int8(-1)
	for s := 0; s < SymmetryCount; s++ {
		if entryMatchesBoardSymmetry(entry, currentBoard, s) {
			expected = inverseSymmetryMove(s, entry.BestMove)
			break
		}
	}
	if expected < 0 {
		t.Fatal("test setup could not find matching symmetry")
	}
	if got.BestMove != expected {
		t.Fatalf("transformed best move = %d, want %d", got.BestMove, expected)
	}
	if currentBoard.cells[got.BestMove] != 0 {
		t.Fatalf("transformed best move %d is not legal on current board", got.BestMove)
	}
	if len(got.Moves) != 1 || got.Moves[0].Move != expected {
		t.Fatalf("transformed moves = %+v, want move %d", got.Moves, expected)
	}
}

func TestTTLockingStress(t *testing.T) {
	// Hammer the lockless TT concurrently; under -race this verifies ttLoad /
	// ttStore are free of data races, and that torn reads are rejected (never
	// surface as a valid entry with a mismatched hash).
	const goroutines = 20
	const iterations = 1000
	done := make(chan bool)

	for g := 0; g < goroutines; g++ {
		go func(id int) {
			for i := 0; i < iterations; i++ {
				h := uint64(i*id) + 1 // avoid hash 0 (reads as empty)
				idx := ttIndex(h)
				if i%2 == 0 {
					ttStore(idx, TTEntry{Hash: h, Score: int8(i), Type: Exact, Depth: int8(id), BestMove: -1})
				} else if e, ok := ttLoad(idx); ok && e.Hash == 0 {
					t.Errorf("ttLoad returned ok with zero hash: %+v", e)
				}
			}
			done <- true
		}(g)
	}

	for g := 0; g < goroutines; g++ {
		<-done
	}
}

func TestGetBestMoveWithLimits(t *testing.T) {
	b := NewMutableBoard()
	b.Play(0)
	b.Play(1)

	limits := SearchLimits{
		WinSeconds:   0.001,
		DrawSeconds:  0.002,
		LimitSeconds: 0.003,
	}
	move, score, limitAborted, earlyCutoff := GetBestMoveWithLimits(b, false, limits)
	if move < 0 || move >= CellCount {
		t.Fatalf("expected legal fallback move, got %d", move)
	}
	t.Logf("GetBestMoveWithLimits returned move %d, score %d, limitAborted %v, earlyCutoff %v", move, score, limitAborted, earlyCutoff)
}

func TestTTStatsCounters(t *testing.T) {
	ClearTT()
	ResetStats()

	if got := GetTTStats(); got != (TTStats{}) {
		t.Fatalf("ResetStats should zero TT counters, got %+v", got)
	}

	b := NewMutableBoard()
	// Leave a handful of empty cells so the search explores a non-trivial tree
	// that probes and stores TT entries (and hits some via transpositions).
	for i := int8(0); i < CellCount-10; i++ {
		b.Play(i)
	}

	GetBestMove(b, false) // defers flushNodes, so counters are flushed on return.

	s := GetTTStats()
	if s.Probes == 0 {
		t.Fatalf("expected TT probes > 0, got %+v", s)
	}
	if s.Stores == 0 {
		t.Fatalf("expected TT stores > 0, got %+v", s)
	}
	if s.Hits > s.Probes {
		t.Fatalf("hits (%d) must not exceed probes (%d)", s.Hits, s.Probes)
	}
	if s.Cutoffs > s.Hits {
		t.Fatalf("cutoffs (%d) must not exceed hits (%d)", s.Cutoffs, s.Hits)
	}
	if r := s.HitRate(); r < 0 || r > 1 {
		t.Fatalf("hit rate out of range: %f", r)
	}
	if r := s.CutoffRate(); r < 0 || r > 1 {
		t.Fatalf("cutoff rate out of range: %f", r)
	}
	t.Logf("TT stats: %+v hitRate=%.3f cutoffRate=%.3f", s, s.HitRate(), s.CutoffRate())

	// The per-depth breakdown must sum back to the aggregate, and each ply must
	// honor the same cutoffs <= hits <= probes invariant.
	byDepth := GetTTStatsByDepth()
	if len(byDepth) == 0 {
		t.Fatal("expected per-depth TT stats, got none")
	}
	var sum TTStats
	for _, d := range byDepth {
		if d.Probes == 0 {
			t.Errorf("ply %d reported with zero probes", d.Depth)
		}
		if d.Hits > d.Probes || d.Cutoffs > d.Hits {
			t.Errorf("ply %d violates cutoffs<=hits<=probes: %+v", d.Depth, d.TTStats)
		}
		sum.Probes += d.Probes
		sum.Hits += d.Hits
		sum.Cutoffs += d.Cutoffs
		sum.Stores += d.Stores
	}
	if sum != s {
		t.Fatalf("per-depth sum %+v != aggregate %+v", sum, s)
	}
}
