// Command proof_tree precomputes the "player 1 can force +1" tree for the blog
// animation: every distinct opening (up to symmetry), every distinct player-2
// reply to it (73 boards in all), and from each of those a perfect-play game to
// the end.
//
// Distinct boards are represented by their lowest cell index. Perfect play
// breaks ties toward the lowest cell index, so the output is deterministic.
// Move scores come from the web app's v3 opening book while it covers the
// position and from the exact solver after that. Each game is checked: its
// final margin must equal the exact value of its position after move 2.
//
//	make proof-tree   # writes ../docs/proof-tree.json
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"

	bh "github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type game struct {
	Opening int      `json:"opening"` // index into the output's openings
	Reply   int      `json:"reply"`   // rank of player 2's reply within its opening
	Cells   []int8   `json:"cells"`   // cell index of each move, in order
	Moves   [][2]int `json:"moves"`   // [row, col] of each move, in order
	Values  []int    `json:"values"`  // exact value (P1 - P2, perfect play) after each move
	Final   int      `json:"final"`   // final margin, P1 - P2
	Mistake bool     `json:"mistake"` // player 2's reply gave up more than the opening's value
	Payload string   `json:"payload"` // playblackhole.com share payload: #/replay/<payload>
}

type output struct {
	Description string  `json:"description"`
	BookBuildID string  `json:"book_build_id"`
	RootValue   int     `json:"root_value"`
	Openings    []int8  `json:"openings"` // cell index of each opening
	Games       []*game `json:"games"`
}

type book struct {
	dir      string
	manifest bh.BookV3Manifest
	mu       sync.Mutex
	shards   map[string][]byte
}

func loadBook(dir string) (*book, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return nil, err
	}
	bk := &book{dir: dir, shards: map[string][]byte{}}
	if err := json.Unmarshal(raw, &bk.manifest); err != nil {
		return nil, err
	}
	return bk, nil
}

// lookup returns the book's move scores for b, if its layer has them.
func (bk *book) lookup(b *bh.MutableBoard) (bh.BookEntry, bool, error) {
	ply := int(b.Filled())
	for _, l := range bk.manifest.Layers {
		if l.Ply != ply {
			continue
		}
		path := bh.BookV3ShardPath(ply, l.ShardBits, bh.BookV3ShardIndex(b.CanonicalHash(), l.ShardBits))
		bk.mu.Lock()
		shard, ok := bk.shards[path]
		if !ok {
			var err error
			shard, err = os.ReadFile(filepath.Join(bk.dir, path))
			if err != nil && !os.IsNotExist(err) {
				bk.mu.Unlock()
				return bh.BookEntry{}, false, err
			}
			bk.shards[path] = shard
		}
		bk.mu.Unlock()
		e, hit := bh.LookupBookV3(b, l.ShardBits, shard)
		return e, hit, nil
	}
	return bh.BookEntry{}, false, nil
}

// scores returns the exact P1-positive score of every legal move of b.
func (bk *book) scores(b *bh.MutableBoard) (map[int8]int, error) {
	out := map[int8]int{}
	e, hit, err := bk.lookup(b)
	if err != nil {
		return nil, err
	}
	if hit {
		for _, m := range e.Moves {
			out[m.Move] = m.Score
		}
		return out, nil
	}
	for _, m := range bh.EvaluateMoves(b.Clone(), false) {
		out[m.Move] = m.Score
	}
	return out, nil
}

// best returns the mover's optimal move (lowest cell index on ties) and its score.
func best(b *bh.MutableBoard, scores map[int8]int) (int8, int) {
	sign := 1
	if b.NextMove() < 0 {
		sign = -1
	}
	move, score := int8(-1), 0
	for i := int8(0); i < bh.CellCount; i++ {
		s, ok := scores[i]
		if ok && (move < 0 || sign*s > sign*score) {
			move, score = i, s
		}
	}
	return move, score
}

// distinctMoves returns b's legal moves with one representative (the lowest
// cell index) per symmetry class of the resulting board.
func distinctMoves(b *bh.MutableBoard) []int8 {
	seen := map[uint64]bool{}
	var out []int8
	for _, i := range b.EmptyIndices() {
		c := b.Clone()
		c.Play(i)
		if h := c.CanonicalHash(); !seen[h] {
			seen[h] = true
			out = append(out, i)
		}
	}
	return out
}

func rowCol(i int8) [2]int {
	row := int((math.Sqrt(float64(8*int(i)+1)) - 1) / 2)
	return [2]int{row, int(i) - row*(row+1)/2}
}

func playOut(bk *book, g *game, rootValue int) error {
	b := bh.NewMutableBoard()
	for _, mv := range g.Cells {
		b.Play(mv)
	}
	for !b.IsGameOver() {
		scores, err := bk.scores(b)
		if err != nil {
			return err
		}
		mv, v := best(b, scores)
		if v != g.Values[len(g.Values)-1] {
			return fmt.Errorf("game %d/%d: value changed from %d to %d at ply %d", g.Opening, g.Reply, g.Values[len(g.Values)-1], v, b.Filled())
		}
		b.Play(mv)
		g.Cells = append(g.Cells, mv)
		g.Values = append(g.Values, v)
	}
	g.Final = b.Score()
	if g.Final != g.Values[1] {
		return fmt.Errorf("game %d/%d: final margin %d, expected %d", g.Opening, g.Reply, g.Final, g.Values[1])
	}
	g.Mistake = g.Values[1] != rootValue
	payload := "1.6."
	for _, mv := range g.Cells {
		g.Moves = append(g.Moves, rowCol(mv))
		payload += strconv.FormatInt(int64(mv), 36)
	}
	g.Payload = payload
	return nil
}

func main() {
	bookDir := flag.String("book", "../black-hole-ts/public/books/solver6/v3", "v3 opening book directory (manifest.json)")
	outPath := flag.String("out", "../docs/proof-tree.json", "output JSON")
	workers := flag.Int("workers", runtime.NumCPU(), "games played out in parallel")
	flag.Parse()

	bk, err := loadBook(*bookDir)
	if err != nil {
		fail(err)
	}
	root := bh.NewMutableBoard()
	rootScores, err := bk.scores(root)
	if err != nil {
		fail(err)
	}
	_, rootValue := best(root, rootScores)

	out := &output{
		Description: "Every opening and every player-2 reply (one board per symmetry class, lowest cell index), " +
			"each played out with perfect play (ties to the lowest cell index). Generated by black-hole-go/cmd/proof_tree.",
		BookBuildID: bk.manifest.BuildID,
		RootValue:   rootValue,
	}
	for oi, o := range distinctMoves(root) {
		out.Openings = append(out.Openings, o)
		b := root.Clone()
		b.Play(o)
		scores, err := bk.scores(b)
		if err != nil {
			fail(err)
		}
		for ri, r := range distinctMoves(b) {
			out.Games = append(out.Games, &game{
				Opening: oi, Reply: ri,
				Cells:  []int8{o, r},
				Values: []int{rootScores[o], scores[r]},
			})
		}
	}

	jobs := make(chan *game)
	errs := make(chan error, len(out.Games))
	var wg sync.WaitGroup
	for w := 0; w < *workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for g := range jobs {
				errs <- playOut(bk, g, rootValue)
			}
		}()
	}
	for _, g := range out.Games {
		jobs <- g
	}
	close(jobs)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			fail(err)
		}
	}

	finals := map[int]int{}
	for _, g := range out.Games {
		finals[g.Final]++
	}
	raw, err := json.MarshalIndent(out, "", " ")
	if err != nil {
		fail(err)
	}
	if err := os.WriteFile(*outPath, append(raw, '\n'), 0o644); err != nil {
		fail(err)
	}
	fmt.Printf("%d openings, %d games, root value %+d, final margins %v -> %s\n", len(out.Openings), len(out.Games), rootValue, finals, *outPath)
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "proof_tree:", err)
	os.Exit(1)
}
