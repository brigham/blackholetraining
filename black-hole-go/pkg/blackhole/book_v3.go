package blackhole

import (
	"encoding/binary"
	"fmt"
	"sort"
)

// Opening book format v3 is the compact binary book the web app loads. It
// stores only what the app needs: the score of every legal move.
//
// The book is split into one layer per ply. A layer is split into 2^shardBits
// shards by the low shardBits of the canonical hash. (The high bits are skewed
// toward zero: the canonical hash is the minimum of the six orientations'
// hashes.) A shard is an array of fixed-size records sorted by key:
//
//	key     BookV3KeyBytes bytes, big-endian: the hash bits above the shard bits
//	scores  one 4-bit score (+BookV3ScoreBias) per empty cell, low nibble first
//
// Scores are P1-positive and listed in ascending cell order of the board's
// canonical orientation (the symmetry whose hash is the canonical hash). The
// position score and best move are not stored; they are derived from the move
// scores, with ties going to the first optimal move in canonical order.
const (
	BookV3Version   = 3
	BookV3Format    = "bhbook"
	BookV3KeyBytes  = 6
	BookV3ScoreBias = 8
	BookV3MinScore  = -BookV3ScoreBias
	BookV3MaxScore  = 15 - BookV3ScoreBias
)

// BookV3Manifest is the manifest.json written next to a v3 book's shards.
type BookV3Manifest struct {
	Version int    `json:"version"`
	Format  string `json:"format"`
	// BuildID is a digest of every shard. Readers add it to shard URLs so a
	// cached shard from another build is never used.
	BuildID        string        `json:"buildId"`
	KeyBytes       int           `json:"keyBytes"`
	ScoreBias      int           `json:"scoreBias"`
	MinPly         int           `json:"minPly"`
	MaxPly         int           `json:"maxPly"`
	CompleteMaxPly int           `json:"completeMaxPly"`
	TotalEntries   int           `json:"totalEntries"`
	TotalBytes     int64         `json:"totalBytes"`
	Layers         []BookV3Layer `json:"layers"`
}

// BookV3Layer describes the shards of one ply. ShardEntries has 2^ShardBits
// counts; a shard with zero entries has no file.
type BookV3Layer struct {
	Ply          int   `json:"ply"`
	Entries      int   `json:"entries"`
	Complete     bool  `json:"complete"`
	ShardBits    int   `json:"shardBits"`
	RecordBytes  int   `json:"recordBytes"`
	ShardEntries []int `json:"shardEntries"`
}

// BookV3RecordBytes is the record size of a ply-ply layer.
func BookV3RecordBytes(ply int) int {
	return BookV3KeyBytes + (CellCount-ply+1)/2
}

// BookV3ShardIndex returns the shard that holds hash.
func BookV3ShardIndex(hash uint64, shardBits int) int {
	return int(hash & (1<<shardBits - 1))
}

// BookV3Key returns the record key of hash: the BookV3KeyBytes*8 bits above
// the shard bits.
func BookV3Key(hash uint64, shardBits int) uint64 {
	return (hash >> shardBits) & (1<<(8*BookV3KeyBytes) - 1)
}

// BookV3ShardPath is a shard's path relative to the manifest.
func BookV3ShardPath(ply, shardBits, shard int) string {
	digits := max((shardBits+3)/4, 1)
	return fmt.Sprintf("p%d/%0*x.bin", ply, digits, shard)
}

// SymmetricCells returns the cells of the board transformed by symmetry s: the
// board whose hashes[0] is this board's hashes[s].
func SymmetricCells(cells [CellCount]int8, s int) [CellCount]int8 {
	var out [CellCount]int8
	for i := 0; i < CellCount; i++ {
		out[symMaps[s][i]] = cells[i]
	}
	return out
}

// canonicalSymmetry returns the canonical hash and the first symmetry that
// produces it.
func (b *MutableBoard) canonicalSymmetry() (uint64, int) {
	best := 0
	for s := 1; s < SymmetryCount; s++ {
		if b.hashes[s] < b.hashes[best] {
			best = s
		}
	}
	return b.hashes[best], best
}

// bookV3MoveOrder returns the board's empty cells in the order the v3 format
// stores their scores: ascending cell index after mapping into the canonical
// orientation.
func bookV3MoveOrder(b *MutableBoard, s int) []int8 {
	var inverse [CellCount]int8
	for i := 0; i < CellCount; i++ {
		inverse[symMaps[s][i]] = int8(i)
	}
	moves := make([]int8, 0, CellCount-int(b.filled))
	for k := 0; k < CellCount; k++ {
		if cell := inverse[k]; b.cells[cell] == 0 {
			moves = append(moves, cell)
		}
	}
	return moves
}

// AppendBookV3Scores appends the packed move scores of board to dst. score
// returns the P1-positive score of each legal move of board (in board's own
// orientation). It also returns the board's canonical hash.
func AppendBookV3Scores(dst []byte, board *MutableBoard, score func(move int8) (int, bool)) ([]byte, uint64, error) {
	hash, s := board.canonicalSymmetry()
	moves := bookV3MoveOrder(board, s)
	start := len(dst)
	dst = append(dst, make([]byte, (len(moves)+1)/2)...)
	for i, mv := range moves {
		v, ok := score(mv)
		if !ok {
			return nil, 0, fmt.Errorf("no score for move %d", mv)
		}
		if v < BookV3MinScore || v > BookV3MaxScore {
			return nil, 0, fmt.Errorf("move %d score %d is outside %d..%d", mv, v, BookV3MinScore, BookV3MaxScore)
		}
		dst[start+i/2] |= byte(v+BookV3ScoreBias) << (4 * (i % 2))
	}
	return dst, hash, nil
}

// PutBookV3Key writes the key of hash into the first BookV3KeyBytes of dst.
func PutBookV3Key(dst []byte, hash uint64, shardBits int) {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], BookV3Key(hash, shardBits))
	copy(dst, buf[8-BookV3KeyBytes:])
}

func bookV3RecordKey(rec []byte) uint64 {
	var buf [8]byte
	copy(buf[8-BookV3KeyBytes:], rec[:BookV3KeyBytes])
	return binary.BigEndian.Uint64(buf[:])
}

// LookupBookV3 finds board in shard, the contents of the shard of board's ply
// layer that its canonical hash maps to. On a hit it returns an entry with the
// move scores, score and best move oriented to board; Line is empty and Cells
// is board's cells.
func LookupBookV3(board *MutableBoard, shardBits int, shard []byte) (BookEntry, bool) {
	ply := int(board.filled)
	rec := BookV3RecordBytes(ply)
	if board.IsGameOver() || len(shard)%rec != 0 {
		return BookEntry{}, false
	}
	hash, s := board.canonicalSymmetry()
	key := BookV3Key(hash, shardBits)
	n := len(shard) / rec
	i := sort.Search(n, func(i int) bool { return bookV3RecordKey(shard[i*rec:]) >= key })
	if i == n || bookV3RecordKey(shard[i*rec:]) != key {
		return BookEntry{}, false
	}
	packed := shard[i*rec+BookV3KeyBytes : (i+1)*rec]

	entry := BookEntry{
		Version:  BookV3Version,
		Hash:     fmt.Sprintf("%016x", hash),
		Ply:      int8(ply),
		NextMove: board.nextMove,
		Cells:    board.cells,
	}
	moves := bookV3MoveOrder(board, s)
	entry.Moves = make([]BookMoveScore, len(moves))
	for j, mv := range moves {
		v := int(packed[j/2]>>(4*(j%2))&0xf) - BookV3ScoreBias
		entry.Moves[j] = BookMoveScore{Move: mv, Score: v}
		if j == 0 || (board.nextMove > 0 && v > entry.Score) || (board.nextMove < 0 && v < entry.Score) {
			entry.Score = v
			entry.BestMove = mv
		}
	}
	return entry, true
}
