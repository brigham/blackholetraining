package blackhole

import "testing"

// BenchmarkSolve runs a deterministic single-threaded search from a fixed
// partially-filled board. Single-threaded keeps the profile free of lock
// contention noise so per-node costs (hashing, TT access, Play/Undo) stand out.
func BenchmarkSolve(b *testing.B) {
	for n := 0; n < b.N; n++ {
		b.StopTimer()
		ClearTT()
		board := NewMutableBoard()
		prefix := int8(CellCount - 13)
		for i := int8(0); i < prefix; i++ {
			board.Play(i)
		}
		ResetStats()
		b.StartTimer()
		GetBestMove(board, false)
	}
}
