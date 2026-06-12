package blackhole

import (
	"os"
	"testing"
)

func TestTTPersistence(t *testing.T) {
	filename := "test_tt.bin"
	defer os.Remove(filename)
	defer os.Remove(filename + ".tmp")

	ClearTT()

	// Add some dummy entries
	TT[100] = TTEntry{Hash: 12345, Score: 10, Type: Exact}
	TT[500] = TTEntry{Hash: 67890, Score: -5, Type: Alpha}
	TT[1000] = TTEntry{Hash: 11111, Score: 0, Type: Beta}

	if err := SaveTT(filename); err != nil {
		t.Fatalf("Failed to save TT: %v", err)
	}

	ClearTT()
	if TT[100].Hash != 0 {
		t.Fatal("TT not cleared correctly")
	}

	if err := LoadTT(filename); err != nil {
		t.Fatalf("Failed to load TT: %v", err)
	}

	if TT[100].Hash != 12345 || TT[100].Score != 10 || TT[100].Type != Exact {
		t.Errorf("TT[100] mismatch: %+v", TT[100])
	}
	if TT[500].Hash != 67890 || TT[500].Score != -5 || TT[500].Type != Alpha {
		t.Errorf("TT[500] mismatch: %+v", TT[500])
	}
	if TT[1000].Hash != 11111 || TT[1000].Score != 0 || TT[1000].Type != Beta {
		t.Errorf("TT[1000] mismatch: %+v", TT[1000])
	}
}

func TestMinimaxCorrectness(t *testing.T) {
	ClearTT()
	b := NewMutableBoard()

	// Set up a game state with 19 pieces played (2 spots left)
	// Remaining pieces: 10, -10
	// Hole will be one of the last two.

	// Fill 19 spots
	for i := int8(0); i < 19; i++ {
		b.Play(i)
	}

	// Remaining: 19, 20.
	// We are Player 2's turn (nextMove is -10)

	move, score := GetBestMove(b, false)

	if move != 19 && move != 20 {
		t.Errorf("Unexpected best move: %d, expected 19 or 20", move)
	}

	// Verify that playing this move and then finishing results in 'score'
	b.Play(move) // 20th piece. Game is now over.

	if !b.IsGameOver() {
		t.Error("Game should be over after 20 pieces")
	}

	finalScore := b.Score()
	if finalScore != score {
		t.Errorf("Search score %d does not match actual final score %d", score, finalScore)
	}
}

func TestMinimaxFullWindowStoresExact(t *testing.T) {
	ClearTT()
	b := NewMutableBoard()

	for i := int8(0); i < 19; i++ {
		b.Play(i)
	}

	score := Minimax(b, -ImpossibleScore-1, ImpossibleScore+1, b.NextMove() > 0, false)
	hash := b.CanonicalHash()
	entry := TT[hash%TTSize]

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
	for i := int8(0); i < 19; i++ {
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
	if entry.Ply != b.Filled() {
		t.Fatalf("entry ply = %d, want %d", entry.Ply, b.Filled())
	}
	if len(entry.Moves) != 2 {
		t.Fatalf("entry moves = %d, want 2", len(entry.Moves))
	}
	if entry.BestMove != 19 && entry.BestMove != 20 {
		t.Fatalf("best move = %d, want 19 or 20", entry.BestMove)
	}
}

func TestTTLockingStress(t *testing.T) {
	// Just ensure no panics/races during many concurrent sharded accesses
	const goroutines = 20
	const iterations = 1000
	done := make(chan bool)

	for g := 0; g < goroutines; g++ {
		go func(id int) {
			for i := 0; i < iterations; i++ {
				h := uint64(i * id)
				l := getLock(h)
				if i%2 == 0 {
					l.Lock()
					TT[h%TTSize].Hash = h
					l.Unlock()
				} else {
					l.RLock()
					_ = TT[h%TTSize].Hash
					l.RUnlock()
				}
			}
			done <- true
		}(g)
	}

	for g := 0; g < goroutines; g++ {
		<-done
	}
}
