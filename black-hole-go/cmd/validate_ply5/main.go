// Command validate_ply5 cross-checks the partial ply-5 book produced by
// solve_v4 against the authoritative ply-0..4 book produced by solve_v3, and
// independently checks that each ply-5 entry is structurally well-formed.
//
// Two families of checks:
//
//  1. Structural (self-contained): every ply-5 entry is rebuilt from its `line`
//     and compared field-by-field (hash, cells, next_move, ply) against the
//     stored values, and its own `moves[]`/`best_move`/`score` are checked for
//     internal consistency (score == min/max of moves, best_move present, etc.).
//
//  2. Cross-check against ply 4: for every ply-4 position, each child's ply-5
//     score must match the ply-4 entry's recorded moves[] score; when the full
//     child set is present the children are min/maxed against the official
//     ply-4 score. Ply-4 positions whose ply-5 children are missing from the
//     task files are reported and fail the run unless -allow-missing is set.
//
// All findings are aggregated by the (provenance, commit) of the task file each
// ply-5 entry came from, so a regression can be pinned to the build that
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
	Provenance string                `json:"provenance"`
	Commit     string                `json:"commit"`
}

// source identifies the build that produced a ply-5 entry.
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

type ply5Rec struct {
	entry blackhole.BookEntry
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

func main() {
	bookPath := flag.String("book", "../opening-book/book_v3.jsonl", "solve_v3 ply 0..4 book (jsonl)")
	resultsDir := flag.String("results", "../opening-book/results", "solve_v4 ply-5 task result dir")
	maxMismatch := flag.Int("max-mismatch", 50, "max detail lines to print per category")
	allowMissing := flag.Bool("allow-missing", false, "don't fail when ply-5 children are missing (partial download)")
	flag.Parse()

	groups := make(map[source]*groupStats)
	g := func(s source) *groupStats {
		gs := groups[s]
		if gs == nil {
			gs = newGroupStats()
			groups[s] = gs
		}
		return gs
	}

	// ---- 1. Load all ply-5 entries, keyed by canonical hash. ----
	ply5 := make(map[uint64]ply5Rec)
	files, err := os.ReadDir(*resultsDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "read results dir: %v\n", err)
		os.Exit(1)
	}
	tasks := 0
	for _, f := range files {
		if !strings.HasPrefix(f.Name(), "task_") || !strings.HasSuffix(f.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(*resultsDir, f.Name()))
		if err != nil {
			fmt.Fprintf(os.Stderr, "read %s: %v\n", f.Name(), err)
			os.Exit(1)
		}
		var res taskResult
		if err := json.Unmarshal(data, &res); err != nil {
			fmt.Fprintf(os.Stderr, "parse %s: %v\n", f.Name(), err)
			os.Exit(1)
		}
		src := source{Provenance: res.Provenance, Commit: res.Commit}
		for _, e := range res.Entries {
			h, err := strconv.ParseUint(e.Hash, 16, 64)
			if err != nil {
				fmt.Fprintf(os.Stderr, "bad hash %q in %s: %v\n", e.Hash, f.Name(), err)
				os.Exit(1)
			}
			ply5[h] = ply5Rec{entry: e, src: src}
		}
		tasks++
	}
	fmt.Printf("Loaded %d ply-5 entries from %d task files.\n", len(ply5), tasks)

	// ---- 2. Structural validation of every ply-5 entry. ----
	board := blackhole.NewMutableBoard()
	shown := make(map[string]int)
	report := func(cat, msg string) {
		if shown[cat] < *maxMismatch {
			shown[cat]++
			fmt.Printf("  [%s] %s\n", cat, msg)
		}
	}
	fmt.Println("Structural checks:")
	for h, rec := range ply5 {
		e := rec.entry
		gs := g(rec.src)
		gs.entries++
		flag := func(cat string) { gs.structErr[cat]++ }

		if e.Version != 1 {
			flag("bad_version")
			report("bad_version", fmt.Sprintf("hash=%s version=%d", e.Hash, e.Version))
		}
		if e.Ply != 5 {
			flag("bad_ply")
			report("bad_ply", fmt.Sprintf("hash=%s ply=%d", e.Hash, e.Ply))
		}

		// Rebuild from line and confirm hash/cells/next_move/ply agree.
		if len(e.Line) != 5 {
			flag("line_bad")
			report("line_bad", fmt.Sprintf("hash=%s line=%v", e.Hash, e.Line))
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
				flag("line_illegal")
				report("line_illegal", fmt.Sprintf("hash=%s line=%v", e.Hash, e.Line))
			} else {
				if board.CanonicalHash() != h {
					flag("hash_mismatch")
					report("hash_mismatch", fmt.Sprintf("stored=%s rebuilt=%016x line=%v", e.Hash, board.CanonicalHash(), e.Line))
				}
				if board.Cells() != e.Cells {
					flag("cells_mismatch")
					report("cells_mismatch", fmt.Sprintf("hash=%s line=%v stored=%v rebuilt=%v", e.Hash, e.Line, e.Cells, board.Cells()))
				}
				if board.NextMove() != e.NextMove {
					flag("nextmove_mismatch")
					report("nextmove_mismatch", fmt.Sprintf("hash=%s stored=%d rebuilt=%d", e.Hash, e.NextMove, board.NextMove()))
				}
				if int(board.Filled()) != int(e.Ply) {
					flag("ply_vs_filled")
					report("ply_vs_filled", fmt.Sprintf("hash=%s ply=%d filled=%d", e.Hash, e.Ply, board.Filled()))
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
			flag("moves_empty")
			report("moves_empty", fmt.Sprintf("hash=%s", e.Hash))
		} else {
			if len(e.Moves) != empties {
				flag("moves_count")
				report("moves_count", fmt.Sprintf("hash=%s moves=%d empties=%d", e.Hash, len(e.Moves), empties))
			}
			seenMove := make(map[int8]bool)
			for _, ms := range e.Moves {
				if !emptyCell[ms.Move] {
					flag("move_not_empty")
					report("move_not_empty", fmt.Sprintf("hash=%s move=%d", e.Hash, ms.Move))
				}
				if seenMove[ms.Move] {
					flag("move_dup")
					report("move_dup", fmt.Sprintf("hash=%s move=%d", e.Hash, ms.Move))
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
				flag("score_not_minmax")
				report("score_not_minmax", fmt.Sprintf("hash=%s score=%d minmax=%d maximizing=%v", e.Hash, e.Score, want, maximizing))
			}
			if !bestSeen {
				flag("bestmove_absent")
				report("bestmove_absent", fmt.Sprintf("hash=%s best_move=%d", e.Hash, e.BestMove))
			} else if bestScore != e.Score {
				flag("bestmove_score")
				report("bestmove_score", fmt.Sprintf("hash=%s best_move=%d bestScore=%d score=%d", e.Hash, e.BestMove, bestScore, e.Score))
			}
		}
	}

	// ---- 3. Cross-check ply-4 book against ply-5 children. ----
	bf, err := os.Open(*bookPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "open book: %v\n", err)
		os.Exit(1)
	}
	defer bf.Close()

	var (
		ply4Total  int
		complete   int
		incomplete int
		scoreOK    int
		scoreBad   int
	)
	missingChildren := make(map[uint64]bool)
	sc := bufio.NewScanner(bf)
	sc.Buffer(make([]byte, 1024*1024), 1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var e blackhole.BookEntry
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			fmt.Fprintf(os.Stderr, "parse book line: %v\n", err)
			os.Exit(1)
		}
		if e.Ply != 4 {
			continue
		}
		// solve_v3 book entries carry no `line`; rebuild it from cells.
		moveLine := e.Line
		if len(moveLine) == 0 {
			var ok bool
			if moveLine, ok = lineFromCells(e.Cells); !ok {
				fmt.Fprintf(os.Stderr, "ply-4 entry %s: cannot rebuild line from cells %v\n", e.Hash, e.Cells)
				os.Exit(1)
			}
		}
		if len(moveLine) != 4 {
			fmt.Fprintf(os.Stderr, "ply-4 entry %s: line %v is not 4 moves\n", e.Hash, moveLine)
			os.Exit(1)
		}
		ply4Total++

		*board = *blackhole.NewMutableBoard()
		for _, m := range moveLine {
			board.Play(m)
		}
		if fmt.Sprintf("%016x", board.CanonicalHash()) != strings.ToLower(e.Hash) {
			fmt.Fprintf(os.Stderr, "ply-4 entry %s: rebuilt hash %016x does not match\n", e.Hash, board.CanonicalHash())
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
			child, ok := ply5[h]
			if !ok {
				allPresent = false
				if !missingChildren[h] {
					missingChildren[h] = true
					report("missing", fmt.Sprintf("ply4=%s line=%v move=%d child=%016x", e.Hash, moveLine, idx, h))
				}
				continue
			}
			gs := g(child.src)
			gs.childFound++
			if rec, has := recorded[idx]; has {
				gs.childCmp++
				if rec == child.entry.Score {
					gs.childMatch++
				} else {
					gs.childBad++
					report("xcheck", fmt.Sprintf("ply4=%s move=%d book=%d ply5=%d (%s)", e.Hash, idx, rec, child.entry.Score, child.src))
				}
			}
			if maximizing {
				if child.entry.Score > best {
					best = child.entry.Score
				}
			} else if child.entry.Score < best {
				best = child.entry.Score
			}
		}
		if !allPresent {
			incomplete++
			continue
		}
		complete++
		if best == e.Score {
			scoreOK++
		} else {
			scoreBad++
			report("backup", fmt.Sprintf("ply4=%s line=%v official=%d backedup=%d", e.Hash, moveLine, e.Score, best))
		}
	}
	if err := sc.Err(); err != nil {
		fmt.Fprintf(os.Stderr, "scan book: %v\n", err)
		os.Exit(1)
	}

	// ---- 4. Per-group report. ----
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
		fmt.Printf("    children located:   %d (compared to ply-4 moves[]: %d)\n", gs.childFound, gs.childCmp)
		fmt.Printf("    cross-check match:  %d\n", gs.childMatch)
		fmt.Printf("    cross-check MISMATCH: %d\n", gs.childBad)
	}

	fmt.Println("\n========================================")
	fmt.Printf("Ply-4 entries examined:    %d\n", ply4Total)
	fmt.Printf("  with all children:       %d\n", complete)
	fmt.Printf("  missing some children:   %d (skipped)\n", incomplete)
	fmt.Printf("Missing ply-5 positions:   %d\n", len(missingChildren))
	fmt.Printf("Minmax-backup matches:     %d\n", scoreOK)
	fmt.Printf("Minmax-backup MISMATCH:    %d\n", scoreBad)
	fmt.Printf("Total structural errors:   %d\n", totalStructBad)
	fmt.Printf("Total cross-check errors:  %d\n", totalXcheckBad)
	fmt.Println("========================================")
	if ply4Total == 0 {
		fmt.Println("RESULT: no ply-4 entries found in the book; nothing was cross-checked.")
		os.Exit(2)
	}
	if len(missingChildren) > 0 && !*allowMissing {
		fmt.Println("RESULT: ply-5 data is INCOMPLETE (see [missing] lines; -allow-missing to ignore).")
		os.Exit(2)
	}
	if totalStructBad > 0 || totalXcheckBad > 0 || scoreBad > 0 {
		fmt.Println("RESULT: ply-5 data did NOT validate cleanly (see groups above).")
		os.Exit(2)
	}
	fmt.Println("RESULT: ply-5 data is structurally sound and consistent with ply 4.")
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
