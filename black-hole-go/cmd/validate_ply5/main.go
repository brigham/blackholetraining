// Command validate_ply5 cross-checks the partial ply-5 book produced by
// solve_v4 against the authoritative ply-0..4 book produced by solve_v3.
//
// For every ply-4 position whose full set of ply-5 children is present in the
// ply-5 results, it backs up the children's scores with a minmax and compares
// the result to the official ply-4 score. A mismatch (or a per-child score that
// disagrees with the ply-4 entry's recorded moves[]) means the ply-5 generator
// is producing wrong data.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type taskResult struct {
	Entries []blackhole.BookEntry `json:"entries"`
}

func main() {
	bookPath := flag.String("book", "../black-hole-ts/artifacts/solver6_book.jsonl", "solve_v3 ply 0..4 book (jsonl)")
	resultsDir := flag.String("results", "../black-hole-ts/artifacts/solver6_results", "solve_v4 ply-5 task result dir")
	maxMismatch := flag.Int("max-mismatch", 50, "max mismatch lines to print")
	flag.Parse()

	// 1. Load all ply-5 entries, keyed by canonical hash.
	ply5 := make(map[uint64]blackhole.BookEntry)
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
		for _, e := range res.Entries {
			if e.Ply != 5 {
				fmt.Fprintf(os.Stderr, "warning: non-ply-5 entry (ply=%d) in %s\n", e.Ply, f.Name())
				continue
			}
			h, err := strconv.ParseUint(e.Hash, 16, 64)
			if err != nil {
				fmt.Fprintf(os.Stderr, "bad hash %q in %s: %v\n", e.Hash, f.Name(), err)
				os.Exit(1)
			}
			ply5[h] = e
		}
		tasks++
	}
	fmt.Printf("Loaded %d ply-5 entries from %d task files.\n", len(ply5), tasks)

	// 2. Stream the ply-0..4 book, validating each ply-4 entry.
	bf, err := os.Open(*bookPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "open book: %v\n", err)
		os.Exit(1)
	}
	defer bf.Close()

	var (
		ply4Total    int
		complete     int // all 16 children present
		incomplete   int
		scoreOK      int
		scoreBad     int
		perMoveBad   int
		mismatchShown int
		childrenFound int // ply-5 children located across all ply-4 entries
		childrenCmp   int // children whose score we compared to moves[]
	)

	sc := bufio.NewScanner(bf)
	sc.Buffer(make([]byte, 1024*1024), 1024*1024)
	board := blackhole.NewMutableBoard()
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
		ply4Total++
		if len(e.Line) != 4 {
			fmt.Fprintf(os.Stderr, "ply-4 entry %s has line len %d, cannot reconstruct\n", e.Hash, len(e.Line))
			incomplete++
			continue
		}

		// Reconstruct the ply-4 board from its line.
		*board = *blackhole.NewMutableBoard()
		for _, m := range e.Line {
			board.Play(m)
		}

		// Map recorded moves[] by cell for per-child cross-checking.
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
		var childMismatch []string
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
				continue
			}
			childrenFound++
			// Per-child: ply-5 score must match the ply-4 entry's moves[] score.
			if rec, has := recorded[idx]; has {
				childrenCmp++
				if rec != child.Score {
					childMismatch = append(childMismatch,
						fmt.Sprintf("move %d: book moves[]=%d ply5=%d", idx, rec, child.Score))
				}
			}
			if maximizing {
				if child.Score > best {
					best = child.Score
				}
			} else {
				if child.Score < best {
					best = child.Score
				}
			}
		}

		if len(childMismatch) > 0 {
			perMoveBad++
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
			if mismatchShown < *maxMismatch {
				mismatchShown++
				fmt.Printf("MISMATCH hash=%s line=%v official=%d backedup=%d childIssues=%v\n",
					e.Hash, e.Line, e.Score, best, childMismatch)
			}
		}
	}
	if err := sc.Err(); err != nil {
		fmt.Fprintf(os.Stderr, "scan book: %v\n", err)
		os.Exit(1)
	}

	fmt.Println("----------------------------------------")
	fmt.Printf("Ply-4 entries:            %d\n", ply4Total)
	fmt.Printf("  with all children:      %d\n", complete)
	fmt.Printf("  missing some children:  %d (skipped)\n", incomplete)
	fmt.Printf("Ply-5 children located:   %d (compared to moves[]: %d)\n", childrenFound, childrenCmp)
	fmt.Printf("Backed-up score matches:  %d\n", scoreOK)
	fmt.Printf("Backed-up score MISMATCH: %d\n", scoreBad)
	fmt.Printf("Per-child score MISMATCH: %d (ply-4 entries with >=1 disagreeing child)\n", perMoveBad)
	fmt.Println("----------------------------------------")
	if scoreBad > 0 || perMoveBad > 0 {
		fmt.Println("RESULT: ply-5 data does NOT validate cleanly against ply-4.")
		os.Exit(2)
	}
	if complete == 0 {
		if childrenCmp > 0 {
			fmt.Printf("RESULT: no ply-4 position has a full child set yet (need more coverage for the\n"+
				"minmax-backup check), but all %d located ply-5 children match solve_v3's\n"+
				"per-move scores exactly. ply-5 data looks consistent so far.\n", childrenCmp)
		} else {
			fmt.Println("RESULT: no ply-5 children of any ply-4 position were located (no overlap yet).")
		}
		return
	}
	fmt.Println("RESULT: all complete ply-4 positions validate via minmax backup, and all located")
	fmt.Println("        children match per-move scores. ply-5 data looks consistent.")
}
