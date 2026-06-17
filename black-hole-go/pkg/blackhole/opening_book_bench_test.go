//go:build smallgame

package blackhole

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// The benchmark starts from a partially-filled board so the remaining game tree
// is shallow (cheap search), then sets the book depth to cover almost all of the
// remaining plies. That materializes many book entries and progress records --
// the I/O the fsync policy governs -- without paying for a deep to-terminal solve,
// which would otherwise dominate the wall time and hide the fsync cost.
const (
	bookBenchPrefix = CellCount - 8 // placements made before building (filled plies)
	bookBenchDepth  = CellCount - 2 // book depth: materialize entries down to here
)

// BenchmarkBookSyncEveryRecord builds an opening book fsyncing after every
// record (the original durability policy). It fsyncs tens of thousands of times
// per build, so a single op takes minutes; it is gated behind BOOK_FSYNC_BENCH=1
// (and skipped under -short) so a casual `go test -bench .` cannot trigger a
// multi-minute run by accident. Run it explicitly to compare against
// BenchmarkBookSyncBatched:
//
//	BOOK_FSYNC_BENCH=1 go test -tags smallgame -run '^$' \
//	  -bench BenchmarkBookSync -benchtime 3x ./pkg/blackhole/
func BenchmarkBookSyncEveryRecord(b *testing.B) {
	if testing.Short() {
		b.Skip("skipping slow per-record fsync benchmark in -short mode")
	}
	if os.Getenv("BOOK_FSYNC_BENCH") != "1" {
		b.Skip("set BOOK_FSYNC_BENCH=1 to run the slow per-record fsync benchmark")
	}
	benchmarkBookBuild(b, OpeningBookOptions{SyncEveryRecord: true})
}

// BenchmarkBookSyncBatched builds the same book with batched fsyncs (the new
// default policy).
func BenchmarkBookSyncBatched(b *testing.B) {
	benchmarkBookBuild(b, OpeningBookOptions{SyncEveryRecord: false})
}

func benchmarkBookBuild(b *testing.B, options OpeningBookOptions) {
	b.Helper()
	var totalEntries, totalProgress int
	for n := 0; n < b.N; n++ {
		b.StopTimer()
		ClearTT()
		ResetStats()
		// A fresh directory per iteration so no existing book/progress short-circuits
		// the work; the build then exercises the full write path every time.
		dir := b.TempDir()
		bookPath := filepath.Join(dir, fmt.Sprintf("book_%d.jsonl", n))
		board := NewMutableBoard()
		for i := int8(0); i < bookBenchPrefix; i++ {
			board.Play(i)
		}
		b.StartTimer()

		_, stats, err := BuildOpeningBookWithOptions(board, bookBenchDepth, bookPath, false, options)
		if err != nil {
			b.Fatalf("build book: %v", err)
		}

		b.StopTimer()
		totalEntries += stats.Written
		totalProgress += stats.ProgressWritten
		b.StartTimer()
	}
	if b.N > 0 {
		b.ReportMetric(float64(totalEntries)/float64(b.N), "entries/op")
		b.ReportMetric(float64(totalProgress)/float64(b.N), "progress/op")
	}
}
