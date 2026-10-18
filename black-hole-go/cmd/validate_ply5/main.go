// Command validate_ply5 cross-checks a frontier layer of the opening book
// produced by solve_v4 (ply 5 by default, any ply via -ply) against the layer
// above it, and independently checks that each frontier entry is structurally
// well-formed.
//
// The parent layer is the authoritative ply-0..4 book produced by solve_v3 when
// validating ply 5, and the previous solve_v4 layer's task results (e.g.
// results/ for ply 6) otherwise.
//
// Two families of checks:
//
//  1. Structural (self-contained): every frontier entry is rebuilt from its
//     `line` and compared field-by-field (hash, cells, next_move, ply) against
//     the stored values, and its own `moves[]`/`best_move`/`score` are checked
//     for internal consistency (score == min/max of moves, best_move present,
//     etc.).
//
//  2. Cross-check against the parent layer: for every parent position, each
//     child's frontier score must match the parent entry's recorded moves[]
//     score; when the full child set is present the children are min/maxed
//     against the parent's score. Parent positions whose children are missing
//     from the task files are reported and fail the run unless -allow-missing
//     is set.
//
// All findings are aggregated by the (provenance, commit) of the task file each
// frontier entry came from, so a regression can be pinned to the build that
// introduced it.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type taskResult struct {
	Entries    []blackhole.BookEntry `json:"entries"`
	Ply        int                   `json:"ply"`
	Provenance string                `json:"provenance"`
	Commit     string                `json:"commit"`
}

// source identifies the build that produced a frontier entry.
type source struct {
	Provenance string
	Commit     string
}

func (s source) String() string {
	p, c := s.Provenance, s.Commit
	if p == "" {
		p = "?"
	}
	if c == "" {
		c = "?"
	}
	return p + "@" + c
}

// childRec keeps only what the cross-check needs, so a 6.5M-entry ply-6
// layer fits comfortably in memory.
type childRec struct {
	score int
	src   source
}

// groupStats accumulates per-(provenance,commit) findings.
type groupStats struct {
	entries    int
	structErr  map[string]int // category -> count
	childFound int
	childCmp   int
	childMatch int
	childBad   int
}

func newGroupStats() *groupStats {
	return &groupStats{structErr: make(map[string]int)}
}

// resultsPrefix must match resultsPrefix in cmd/solve_v4.
func resultsPrefix(ply int) string {
	if ply == 5 {
		return "results"
	}
	return fmt.Sprintf("results_ply%d", ply)
}

func main() {
	ply := flag.Int("ply", 5, "frontier ply to validate")
	bookPath := flag.String("book", "../opening-book/book_v3.jsonl", "solve_v3 ply 0..4 book (jsonl); the parent layer for -ply=5")
	resultsDir := flag.String("results", "", "solve_v4 task result dir for the frontier ply (default ../opening-book/<results prefix>)")
	parentDir := flag.String("parent-results", "", "solve_v4 task result dir for the parent ply when -ply>5 (default ../opening-book/<parent results prefix>)")
	maxMismatch := flag.Int("max-mismatch", 50, "max detail lines to print per category")
	allowMissing := flag.Bool("allow-missing", false, "don't fail when frontier children are missing (partial download)")
	flag.Parse()

	if *ply < 5 || *ply >= blackhole.CellCount {
		fmt.Fprintf(os.Stderr, "-ply must be at least 5 (the solve_v3 book covers plies 0..4)\n")
		os.Exit(1)
	}
	if *resultsDir == "" {
		*resultsDir = filepath.Join("..", "opening-book", resultsPrefix(*ply))
	}
	if *parentDir == "" {
		*parentDir = filepath.Join("..", "opening-book", resultsPrefix(*ply-1))
	}
	parentPly := *ply - 1

	groups := make(map[source]*groupStats)
	g := func(s source) *groupStats {
		gs := groups[s]
		if gs == nil {
			gs = newGroupStats()
			groups[s] = gs
		}
		return gs
	}

	board := blackhole.NewMutableBoard()
	shown := make(map[string]int)
	report := func(cat, msg string) {
		if shown[cat] < *maxMismatch {
			shown[cat]++
			fmt.Printf("  [%s] %s\n", cat, msg)
		}
	}

	// ---- 1. Load all frontier entries, keyed by canonical hash, running
	// structural validation on each as it is loaded. ----
	fmt.Printf("Loading ply-%d entries from %s (structural checks inline):\n", *ply, *resultsDir)
	children := make(map[uint64]childRec)
	tasks := 0
	err := forEachTaskFile(*resultsDir, func(name string, res *taskResult) {
		src := source{Provenance: res.Provenance, Commit: res.Commit}
		gs := g(src)
		// Results written before the ply field existed are all ply 5.
		resPly := res.Ply
		if resPly == 0 {
			resPly = 5
		}
		if resPly != *ply {
			gs.structErr["task_ply"]++
			report("task_ply", fmt.Sprintf("file=%s ply=%d", name, resPly))
		}
		for _, e := range res.Entries {
			h, err := strconv.ParseUint(e.Hash, 16, 64)
			if err != nil {
				fmt.Fprintf(os.Stderr, "bad hash %q in %s: %v\n", e.Hash, name, err)
				os.Exit(1)
			}
			gs.entries++
			checkStructure(board, h, e, *ply, func(cat, msg string) {
				gs.structErr[cat]++
				report(cat, msg)
			})
			children[h] = childRec{score: e.Score, src: src}
		}
		tasks++
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Printf("Loaded %d ply-%d entries from %d task files.\n", len(children), *ply, tasks)

	// ---- 2. Cross-check the parent layer against its frontier children. ----
	var (
		parentTotal int
		complete    int
		incomplete  int
		scoreOK     int
		scoreBad    int
	)
	missingChildren := make(map[uint64]bool)
	checkParent := func(e blackhole.BookEntry) {
		// solve_v3 book entries carry no `line`; rebuild it from cells.
		moveLine := e.Line
		if len(moveLine) == 0 {
			var ok bool
			if moveLine, ok = lineFromCells(e.Cells); !ok {
				fmt.Fprintf(os.Stderr, "ply-%d entry %s: cannot rebuild line from cells %v\n", parentPly, e.Hash, e.Cells)
				os.Exit(1)
			}
		}
		if len(moveLine) != parentPly {
			fmt.Fprintf(os.Stderr, "ply-%d entry %s: line %v is not %d moves\n", parentPly, e.Hash, moveLine, parentPly)
			os.Exit(1)
		}
		parentTotal++

		*board = *blackhole.NewMutableBoard()
		for _, m := range moveLine {
			board.Play(m)
		}
		if fmt.Sprintf("%016x", board.CanonicalHash()) != strings.ToLower(e.Hash) {
			fmt.Fprintf(os.Stderr, "ply-%d entry %s: rebuilt hash %016x does not match\n", parentPly, e.Hash, board.CanonicalHash())
			os.Exit(1)
		}
		recorded := make(map[int8]int, len(e.Moves))
		for _, ms := range e.Moves {
			recorded[ms.Move] = ms.Score
		}
		maximizing := board.NextMove() > 0
		best := 1 << 30
		if maximizing {
			best = -(1 << 30)
		}
		cells := board.Cells()
		allPresent := true
		for idx := int8(0); idx < blackhole.CellCount; idx++ {
			if cells[idx] != 0 {
				continue
			}
			board.Play(idx)
			h := board.CanonicalHash()
			board.Undo()
			child, ok := children[h]
			if !ok {
				allPresent = false
				if !missingChildren[h] {
					missingChildren[h] = true
					report("missing", fmt.Sprintf("ply%d=%s line=%v move=%d child=%016x", parentPly, e.Hash, moveLine, idx, h))
				}
				continue
			}
			gs := g(child.src)
			gs.childFound++
			if rec, has := recorded[idx]; has {
				gs.childCmp++
				if rec == child.score {
					gs.childMatch++
				} else {
					gs.childBad++
					report("xcheck", fmt.Sprintf("ply%d=%s move=%d parent=%d child=%d (%s)", parentPly, e.Hash, idx, rec, child.score, child.src))
				}
			}
			if maximizing {
				if child.score > best {
					best = child.score
				}
			} else if child.score < best {
				best = child.score
			}
		}
		if !allPresent {
			incomplete++
			return
		}
		complete++
		if best == e.Score {
			scoreOK++
		} else {
			scoreBad++
			report("backup", fmt.Sprintf("ply%d=%s line=%v official=%d backedup=%d", parentPly, e.Hash, moveLine, e.Score, best))
		}
	}

	if parentPly <= 4 {
		fmt.Printf("Cross-checking against ply-%d entries in %s\n", parentPly, *bookPath)
		err = forEachBookEntry(*bookPath, func(e blackhole.BookEntry) {
			if int(e.Ply) == parentPly {
				checkParent(e)
			}
		})
	} else {
		fmt.Printf("Cross-checking against ply-%d task results in %s\n", parentPly, *parentDir)
		err = forEachTaskFile(*parentDir, func(name string, res *taskResult) {
			for _, e := range res.Entries {
				if int(e.Ply) != parentPly {
					fmt.Fprintf(os.Stderr, "parent entry %s in %s is at ply %d, expected %d\n", e.Hash, name, e.Ply, parentPly)
					os.Exit(1)
				}
				checkParent(e)
			}
		})
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}

	// ---- 3. Per-group report. ----
	keys := make([]source, 0, len(groups))
	for k := range groups {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i].String() < keys[j].String() })

	fmt.Println("========================================")
	fmt.Println("Per-(provenance, commit) summary:")
	totalStructBad := 0
	totalXcheckBad := 0
	for _, k := range keys {
		gs := groups[k]
		structBad := 0
		for _, n := range gs.structErr {
			structBad += n
		}
		totalStructBad += structBad
		totalXcheckBad += gs.childBad
		fmt.Printf("\n  %s\n", k)
		fmt.Printf("    entries:            %d\n", gs.entries)
		fmt.Printf("    structural errors:  %d\n", structBad)
		if structBad > 0 {
			cats := make([]string, 0, len(gs.structErr))
			for c := range gs.structErr {
				cats = append(cats, c)
			}
			sort.Strings(cats)
			for _, c := range cats {
				fmt.Printf("        %-20s %d\n", c, gs.structErr[c])
			}
		}
		fmt.Printf("    children located:   %d (compared to ply-%d moves[]: %d)\n", gs.childFound, parentPly, gs.childCmp)
		fmt.Printf("    cross-check match:  %d\n", gs.childMatch)
		fmt.Printf("    cross-check MISMATCH: %d\n", gs.childBad)
	}

	fmt.Println("\n========================================")
	fmt.Printf("Ply-%d entries examined:    %d\n", parentPly, parentTotal)
	fmt.Printf("  with all children:       %d\n", complete)
	fmt.Printf("  missing some children:   %d (skipped)\n", incomplete)
	fmt.Printf("Missing ply-%d positions:   %d\n", *ply, len(missingChildren))
	fmt.Printf("Minmax-backup matches:     %d\n", scoreOK)
	fmt.Printf("Minmax-backup MISMATCH:    %d\n", scoreBad)
	fmt.Printf("Total structural errors:   %d\n", totalStructBad)
	fmt.Printf("Total cross-check errors:  %d\n", totalXcheckBad)
	fmt.Println("========================================")
	if parentTotal == 0 {
		fmt.Printf("RESULT: no ply-%d parent entries found; nothing was cross-checked.\n", parentPly)
		os.Exit(2)
	}
	if len(missingChildren) > 0 && !*allowMissing {
		fmt.Printf("RESULT: ply-%d data is INCOMPLETE (see [missing] lines; -allow-missing to ignore).\n", *ply)
		os.Exit(2)
	}
	if totalStructBad > 0 || totalXcheckBad > 0 || scoreBad > 0 {
		fmt.Printf("RESULT: ply-%d data did NOT validate cleanly (see groups above).\n", *ply)
		os.Exit(2)
	}
	fmt.Printf("RESULT: ply-%d data is structurally sound and consistent with ply %d.\n", *ply, parentPly)
}

// checkStructure validates one frontier entry on its own: it is rebuilt from
// its line and compared against the stored fields, and its moves[], score and
// best_move must be internally consistent.
func checkStructure(board *blackhole.MutableBoard, h uint64, e blackhole.BookEntry, ply int, flag func(cat, msg string)) {
	if e.Version != 1 {
		flag("bad_version", fmt.Sprintf("hash=%s version=%d", e.Hash, e.Version))
	}
	if int(e.Ply) != ply {
		flag("bad_ply", fmt.Sprintf("hash=%s ply=%d", e.Hash, e.Ply))
	}

	// Rebuild from line and confirm hash/cells/next_move/ply agree.
	if len(e.Line) != ply {
		flag("line_bad", fmt.Sprintf("hash=%s line=%v", e.Hash, e.Line))
	} else {
		*board = *blackhole.NewMutableBoard()
		ok := true
		seen := make(map[int8]bool)
		for _, m := range e.Line {
			if m < 0 || m >= blackhole.CellCount || seen[m] {
				ok = false
				break
			}
			seen[m] = true
			board.Play(m)
		}
		if !ok {
			flag("line_illegal", fmt.Sprintf("hash=%s line=%v", e.Hash, e.Line))
		} else {
			if board.CanonicalHash() != h {
				flag("hash_mismatch", fmt.Sprintf("stored=%s rebuilt=%016x line=%v", e.Hash, board.CanonicalHash(), e.Line))
			}
			if board.Cells() != e.Cells {
				flag("cells_mismatch", fmt.Sprintf("hash=%s line=%v stored=%v rebuilt=%v", e.Hash, e.Line, e.Cells, board.Cells()))
			}
			if board.NextMove() != e.NextMove {
				flag("nextmove_mismatch", fmt.Sprintf("hash=%s stored=%d rebuilt=%d", e.Hash, e.NextMove, board.NextMove()))
			}
			if int(board.Filled()) != int(e.Ply) {
				flag("ply_vs_filled", fmt.Sprintf("hash=%s ply=%d filled=%d", e.Hash, e.Ply, board.Filled()))
			}
		}
	}

	// moves[] sanity: one per empty cell, each on an empty cell, distinct.
	empties := 0
	emptyCell := make(map[int8]bool)
	for i := int8(0); i < blackhole.CellCount; i++ {
		if e.Cells[i] == 0 {
			empties++
			emptyCell[i] = true
		}
	}
	if len(e.Moves) == 0 {
		flag("moves_empty", fmt.Sprintf("hash=%s", e.Hash))
		return
	}
	if len(e.Moves) != empties {
		flag("moves_count", fmt.Sprintf("hash=%s moves=%d empties=%d", e.Hash, len(e.Moves), empties))
	}
	seenMove := make(map[int8]bool)
	for _, ms := range e.Moves {
		if !emptyCell[ms.Move] {
			flag("move_not_empty", fmt.Sprintf("hash=%s move=%d", e.Hash, ms.Move))
		}
		if seenMove[ms.Move] {
			flag("move_dup", fmt.Sprintf("hash=%s move=%d", e.Hash, ms.Move))
		}
		seenMove[ms.Move] = true
	}

	// score must be the min/max of the children, and best_move must be
	// a listed move whose score equals that value.
	maximizing := e.NextMove > 0
	want := e.Moves[0].Score
	bestSeen, bestScore := false, 0
	for _, ms := range e.Moves {
		if maximizing {
			if ms.Score > want {
				want = ms.Score
			}
		} else if ms.Score < want {
			want = ms.Score
		}
		if ms.Move == e.BestMove {
			bestSeen = true
			bestScore = ms.Score
		}
	}
	if e.Score != want {
		flag("score_not_minmax", fmt.Sprintf("hash=%s score=%d minmax=%d maximizing=%v", e.Hash, e.Score, want, maximizing))
	}
	if !bestSeen {
		flag("bestmove_absent", fmt.Sprintf("hash=%s best_move=%d", e.Hash, e.BestMove))
	} else if bestScore != e.Score {
		flag("bestmove_score", fmt.Sprintf("hash=%s best_move=%d bestScore=%d score=%d", e.Hash, e.BestMove, bestScore, e.Score))
	}
}

// forEachTaskFile parses every task_*.json in dir and hands it to fn.
func forEachTaskFile(dir string, fn func(name string, res *taskResult)) error {
	files, err := os.ReadDir(dir)
	if err != nil {
		return fmt.Errorf("read results dir: %w", err)
	}
	for _, f := range files {
		if !strings.HasPrefix(f.Name(), "task_") || !strings.HasSuffix(f.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, f.Name()))
		if err != nil {
			return fmt.Errorf("read %s: %w", f.Name(), err)
		}
		var res taskResult
		if err := json.Unmarshal(data, &res); err != nil {
			return fmt.Errorf("parse %s: %w", f.Name(), err)
		}
		fn(f.Name(), &res)
	}
	return nil
}

// forEachBookEntry streams a jsonl opening book.
func forEachBookEntry(path string, fn func(e blackhole.BookEntry)) error {
	bf, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("open book: %w", err)
	}
	defer bf.Close()
	sc := bufio.NewScanner(bf)
	sc.Buffer(make([]byte, 1024*1024), 1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var e blackhole.BookEntry
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			return fmt.Errorf("parse book line: %w", err)
		}
		fn(e)
	}
	if err := sc.Err(); err != nil {
		return fmt.Errorf("scan book: %w", err)
	}
	return nil
}

// lineFromCells recovers a move sequence from a board's cells. Pieces are
// played in the order +1, -1, +2, -2, ... (P1 positive, P2 negative), so the
// cell holding each value in that order is the move that placed it.
func lineFromCells(cells [blackhole.CellCount]int8) ([]int8, bool) {
	where := make(map[int8]int8)
	for i, v := range cells {
		if v != 0 {
			if _, dup := where[v]; dup {
				return nil, false
			}
			where[v] = int8(i)
		}
	}
	line := make([]int8, 0, len(where))
	for k := int8(1); len(line) < len(where); k++ {
		for _, v := range []int8{k, -k} {
			if len(line) == len(where) {
				break
			}
			idx, ok := where[v]
			if !ok {
				return nil, false
			}
			line = append(line, idx)
		}
	}
	return line, true
}
