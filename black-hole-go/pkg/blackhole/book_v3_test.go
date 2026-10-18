package blackhole

import (
	"math/rand"
	"sort"
	"testing"
)

// randomBookBoard plays ply random moves. It returns nil for a board with a
// symmetry of its own, since random move scores would not respect it.
func randomBookBoard(rng *rand.Rand, ply int) *MutableBoard {
	b := NewMutableBoard()
	for i := 0; i < ply; i++ {
		empty := b.EmptyIndices()
		b.Play(empty[rng.Intn(len(empty))])
	}
	hash := b.CanonicalHash()
	matches := 0
	for s := 0; s < SymmetryCount; s++ {
		if b.hashes[s] == hash {
			matches++
		}
	}
	if matches > 1 {
		return nil
	}
	return b
}

func TestBookV3LookupMatchesTransform(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	for _, ply := range []int{3, 4, 6, 12, 19} {
		const shardBits = 4
		rec := BookV3RecordBytes(ply)
		type built struct {
			hash   uint64
			record []byte
			entry  BookEntry
		}
		var items []built
		seen := map[uint64]bool{}
		for len(items) < 200 {
			b := randomBookBoard(rng, ply)
			if b == nil || seen[b.CanonicalHash()] {
				continue
			}
			entry := BookEntry{Cells: b.Cells()}
			scores := map[int8]int{}
			for _, mv := range b.EmptyIndices() {
				v := rng.Intn(16) - BookV3ScoreBias
				scores[mv] = v
				entry.Moves = append(entry.Moves, BookMoveScore{Move: mv, Score: v})
			}
			record := make([]byte, BookV3KeyBytes, rec)
			record, hash, err := AppendBookV3Scores(record, b, func(mv int8) (int, bool) {
				v, ok := scores[mv]
				return v, ok
			})
			if err != nil {
				t.Fatal(err)
			}
			if len(record) != rec {
				t.Fatalf("ply %d: record is %d bytes, want %d", ply, len(record), rec)
			}
			PutBookV3Key(record, hash, shardBits)
			seen[hash] = true
			items = append(items, built{hash, record, entry})
		}

		sort.Slice(items, func(i, j int) bool { return BookV3Key(items[i].hash, shardBits) < BookV3Key(items[j].hash, shardBits) })
		shards := map[int][]byte{}
		for _, it := range items {
			idx := BookV3ShardIndex(it.hash, shardBits)
			shards[idx] = append(shards[idx], it.record...)
		}

		for _, it := range items {
			for s := 0; s < SymmetryCount; s++ {
				cells := SymmetricCells(it.entry.Cells, s)
				board, err := BoardFromCells(cells[:])
				if err != nil {
					t.Fatal(err)
				}
				if board.CanonicalHash() != it.hash {
					t.Fatalf("ply %d symmetry %d: hash changed", ply, s)
				}
				want, ok := TransformBookEntryForBoard(it.entry, board)
				if !ok {
					t.Fatalf("ply %d symmetry %d: transform failed", ply, s)
				}
				got, ok := LookupBookV3(board, shardBits, shards[BookV3ShardIndex(it.hash, shardBits)])
				if !ok {
					t.Fatalf("ply %d symmetry %d: lookup missed", ply, s)
				}
				wantScores := map[int8]int{}
				for _, m := range want.Moves {
					wantScores[m.Move] = m.Score
				}
				if len(got.Moves) != len(wantScores) {
					t.Fatalf("ply %d symmetry %d: %d moves, want %d", ply, s, len(got.Moves), len(wantScores))
				}
				best := got.Moves[0].Score
				for _, m := range got.Moves {
					if w, ok := wantScores[m.Move]; !ok || w != m.Score {
						t.Fatalf("ply %d symmetry %d: move %d score %d, want %d (present %v)", ply, s, m.Move, m.Score, w, ok)
					}
					if (board.NextMove() > 0 && m.Score > best) || (board.NextMove() < 0 && m.Score < best) {
						best = m.Score
					}
				}
				if got.Score != best || wantScores[got.BestMove] != best {
					t.Fatalf("ply %d symmetry %d: score %d best move %d, want score %d", ply, s, got.Score, got.BestMove, best)
				}
			}
		}

		// A board that isn't in the book must miss.
		for tries := 0; tries < 50; tries++ {
			b := randomBookBoard(rng, ply)
			if b == nil || seen[b.CanonicalHash()] {
				continue
			}
			if _, ok := LookupBookV3(b, shardBits, shards[BookV3ShardIndex(b.CanonicalHash(), shardBits)]); ok {
				t.Fatalf("ply %d: lookup hit a board that isn't in the book", ply)
			}
		}
	}
}

func TestBookV3ScoreRange(t *testing.T) {
	b := NewMutableBoard()
	for _, v := range []int{BookV3MinScore - 1, BookV3MaxScore + 1} {
		if _, _, err := AppendBookV3Scores(nil, b, func(int8) (int, bool) { return v, true }); err == nil {
			t.Fatalf("score %d: expected an error", v)
		}
	}
}
