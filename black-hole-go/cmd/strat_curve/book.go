package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"sync"
)

// The opening book is used ONLY by the verifier and analysis tools (as a
// fast exact oracle for positions at plies 0..6), never inside a strategy.

type bookEntry struct {
	cells [Cells]int8
	score int8
	mv    [Cells]int8 // exact child value per cell in entry orientation; Inf = illegal/unknown
	full  bool        // mv populated
}

var (
	book     map[uint64]*bookEntry
	bookOnce sync.Once
	bookPath = envStr("BOOK", "../opening-book/book_v3.jsonl")
	gapPath  = envStr("BOOK_GAP", "../docs/opening-book-gap-ply5.jsonl")
	fillPath = envStr("BOOK_FILL", "../docs/strategy-curve/book-fill-ply5.jsonl")
)

func envStr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

func loadBook() {
	bookOnce.Do(func() {
		book = make(map[uint64]*bookEntry, 450000)
		add := func(line []int8, score int, moves []struct{ Move, Score int }) {
			b := NewBoard()
			for _, m := range line {
				b.Play(m)
			}
			e := &bookEntry{cells: b.Cell, score: int8(score)}
			for i := range e.mv {
				e.mv[i] = Inf
			}
			if len(moves) > 0 {
				e.full = true
				for _, m := range moves {
					e.mv[m.Move] = int8(m.Score)
				}
			}
			book[b.Key()] = e
		}
		f, err := os.Open(bookPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "book:", err)
			os.Exit(1)
		}
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 1<<20), 1<<20)
		for sc.Scan() {
			var r struct {
				Ply   int
				Score int
				Cells []int8
				Moves []struct{ Move, Score int }
			}
			if err := json.Unmarshal(sc.Bytes(), &r); err != nil {
				panic(err)
			}
			add(lineFromCells(r.Cells), r.Score, r.Moves)
		}
		f.Close()
		if g, err := os.Open(gapPath); err == nil {
			sc := bufio.NewScanner(g)
			for sc.Scan() {
				var r struct {
					Moves      []int8
					Score      int
					MoveScores []struct{ Move, Score int } `json:"move_scores"`
				}
				json.Unmarshal(sc.Bytes(), &r)
				add(r.Moves, r.Score, r.MoveScores)
			}
			g.Close()
		}
		// Children of ply-5 entries lacking per-move scores, solved once by
		// `strat_curve fillgap` (exact).
		if g, err := os.Open(fillPath); err == nil {
			sc := bufio.NewScanner(g)
			for sc.Scan() {
				var r struct {
					Moves      []int8
					Score      int
					MoveScores []struct{ Move, Score int } `json:"move_scores"`
				}
				json.Unmarshal(sc.Bytes(), &r)
				add(r.Moves, r.Score, r.MoveScores)
			}
			g.Close()
		}
		nf := 0
		for _, e := range book {
			if !e.full {
				nf++
			}
		}
		fmt.Fprintf(os.Stderr, "book: %d entries (%d without move scores)\n", len(book), nf)
	})
}

// orient finds s such that b.Cell[symMap[s][i]] == e.cells[i] for all i.
func orient(b *Board, e *bookEntry) int {
	for s := 0; s < NSym; s++ {
		ok := true
		for i := 0; i < Cells && ok; i++ {
			// Safe pieces are interchangeable (only their locked sum, which is
			// in the key, matters), so compare occupancy there, values elsewhere.
			j := symMap[s][i]
			if b.Open[j] == 0 && b.Cell[j] != 0 {
				ok = e.cells[i] != 0
			} else if b.Cell[j] != e.cells[i] {
				ok = false
			}
		}
		if ok {
			return s
		}
	}
	return -1
}

// BookChildValues returns exact values of every legal move at b (ply<=5) indexed
// by actual cell, or ok=false.
func BookChildValues(b *Board) (vals [Cells]int8, ok bool) {
	e := book[b.Key()]
	if e == nil || !e.full {
		return vals, false
	}
	s := orient(b, e)
	if s < 0 {
		return vals, false
	}
	for i := range vals {
		vals[i] = Inf
	}
	for i := 0; i < Cells; i++ {
		vals[symMap[s][i]] = e.mv[i]
	}
	return vals, true
}

var (
	valCacheOnce sync.Once
	valCacheMu   sync.RWMutex
	valCache     map[uint64]int8
	valCacheFile *os.File
	valCachePath = envStr("VAL_CACHE", "/Users/brigham/.gemini/antigravity-cli/brain/ee3996e3-7221-4dcb-b912-bb14978c88a3/scratch/val_cache.bin")
)

func initValCache() {
	valCacheOnce.Do(func() {
		valCache = make(map[uint64]int8, 500000)
		loadLabeledJSONL := func(path string) {
			f, err := os.Open(path)
			if err != nil {
				return
			}
			defer f.Close()
			sc := bufio.NewScanner(f)
			sc.Buffer(make([]byte, 1<<20), 1<<20)
			for sc.Scan() {
				var r struct {
					Score int
					Cells []int8
					Moves []struct{ Move, Score int }
				}
				if json.Unmarshal(sc.Bytes(), &r) != nil || len(r.Cells) != Cells {
					continue
				}
				b := NewBoard()
				for _, m := range lineFromCells(r.Cells) {
					b.Play(m)
				}
				valCache[b.Key()] = int8(r.Score)
				ttPut(b.Key(), r.Score, r.Score, -1)
				for _, m := range r.Moves {
					b.Play(int8(m.Move))
					valCache[b.Key()] = int8(m.Score)
					ttPut(b.Key(), m.Score, m.Score, -1)
					b.Undo()
				}
			}
		}
		for _, p := range []string{
			"../opening-book/gap-labels/gap_ply6_2k.jsonl",
			"../opening-book/gap-labels/gap_ply7_5k.jsonl",
			"../opening-book/gap-labels/gap_ply8_10k.jsonl",
			"../opening-book/gap-labels/gap_ply10-18_3200.jsonl",
			"/Users/brigham/.gemini/antigravity-cli/brain/ee3996e3-7221-4dcb-b912-bb14978c88a3/scratch/onpolicy_phase_50.jsonl",
		} {
			loadLabeledJSONL(p)
		}
		if data, err := os.ReadFile(valCachePath); err == nil {
			for i := 0; i+9 <= len(data); i += 9 {
				var k uint64
				for j := 0; j < 8; j++ {
					k |= uint64(data[i+j]) << (8 * j)
				}
				v := int8(data[i+8])
				valCache[k] = v
				ttPut(k, int(v), int(v), -1)
			}
		}
		valCacheFile, _ = os.OpenFile(valCachePath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	})
}

func cacheGet(k uint64) (int, bool) {
	initValCache()
	valCacheMu.RLock()
	v, ok := valCache[k]
	valCacheMu.RUnlock()
	return int(v), ok
}

func cachePut(k uint64, v int) {
	initValCache()
	valCacheMu.Lock()
	if _, exists := valCache[k]; !exists {
		valCache[k] = int8(v)
		if valCacheFile != nil {
			var buf [9]byte
			for j := 0; j < 8; j++ {
				buf[j] = byte(k >> (8 * j))
			}
			buf[8] = byte(int8(v))
			_, _ = valCacheFile.Write(buf[:])
		}
	}
	valCacheMu.Unlock()
	ttPut(k, v, v, -1)
}

// FastValue is the exact value of b, from the book when ply<=6, else solved.
func FastValue(b *Board) int {
	if book != nil && b.Ply <= 6 {
		if b.Ply <= 5 {
			if e := book[b.Key()]; e != nil {
				return int(e.score)
			}
		} else {
			last := b.Hist[b.Ply-1]
			b.Undo()
			vals, ok := BookChildValues(b)
			b.Play(last)
			if ok && vals[last] != Inf {
				return int(vals[last])
			}
		}
	}
	if b.Ply >= 6 && b.Ply <= 15 {
		if v, ok := cacheGet(b.Key()); ok {
			return v
		}
	}
	if book != nil && b.Ply <= 6 && os.Getenv("DEBUG") != "" {
		fmt.Fprintf(os.Stderr, "book miss ply %d: %v\n", b.Ply, b.Hist[:b.Ply])
	}
	v := Value(b)
	if b.Ply >= 6 && b.Ply <= 15 {
		cachePut(b.Key(), v)
	}
	return v
}

// FastSolve is Solve with the book shortcut (exact values need no window).
func FastSolve(b *Board, alpha, beta int) int {
	if book != nil && b.Ply <= 6 {
		return FastValue(b)
	}
	if b.Ply >= 6 && b.Ply <= 15 {
		if v, ok := cacheGet(b.Key()); ok {
			return v
		}
	}
	return Solve(b, alpha, beta)
}

// lineFromCells recovers the placement order from piece values
// (+1,-1,+2,-2,...), which fully determines the position.
func lineFromCells(cells []int8) []int8 {
	var line [Plies]int8
	n := 0
	for i, v := range cells {
		if v == 0 {
			continue
		}
		p := 2 * (int(v) - 1)
		if v < 0 {
			p = 2*int(-v) - 1
		}
		line[p] = int8(i)
		n++
	}
	return line[:n]
}

// cmdFillGap solves every child of book entries (ply<=5) that lack per-move
// scores and appends them to fillPath.
func cmdFillGap() {
	loadBook()
	var todo []*bookEntry
	for _, e := range book {
		if !e.full {
			todo = append(todo, e)
		}
	}
	// Positions at plies 0..5 absent from the book entirely.
	seen := map[uint64]bool{}
	var enum func(b *Board)
	enum = func(b *Board) {
		k := b.Key()
		if seen[k] {
			return
		}
		seen[k] = true
		if book[k] == nil {
			todo = append(todo, &bookEntry{cells: b.Cell, score: Inf})
		}
		if b.Ply == 5 {
			return
		}
		for _, c := range b.Moves(nil) {
			b.Play(c)
			enum(b)
			b.Undo()
		}
	}
	root := NewBoard()
	enum(&root)
	fmt.Fprintf(os.Stderr, "enumerated %d positions (plies 0-5); %d to solve\n", len(seen), len(todo))
	f, err := os.OpenFile(fillPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		panic(err)
	}
	defer f.Close()
	for i, e := range todo {
		line := lineFromCells(e.cells[:])
		b := NewBoard()
		for _, m := range line {
			b.Play(m)
		}
		type ms struct {
			Move  int `json:"move"`
			Score int `json:"score"`
		}
		var out []ms
		var mu sync.Mutex
		var wg sync.WaitGroup
		for _, c := range b.Moves(nil) {
			wg.Add(1)
			go func(c int8) {
				defer wg.Done()
				bb := b
				bb.Play(c)
				v := Value(&bb)
				mu.Lock()
				out = append(out, ms{int(c), v})
				mu.Unlock()
			}(c)
		}
		wg.Wait()
		best := out[0].Score
		for _, m := range out {
			if (b.Mover() > 0 && m.Score > best) || (b.Mover() < 0 && m.Score < best) {
				best = m.Score
			}
		}
		if e.score != Inf && best != int(e.score) {
			fmt.Fprintf(os.Stderr, "MISMATCH %v book=%d solved=%d\n", line, e.score, best)
		}
		j, _ := json.Marshal(map[string]any{"moves": line, "score": best, "move_scores": out})
		f.Write(append(j, '\n'))
		fmt.Fprintf(os.Stderr, "fillgap %d/%d %v score %d\n", i+1, len(todo), line, best)
	}
}
