// Command build_book_v3 converts the 6-row opening book into the compact
// binary format v3 the web app loads (see pkg/blackhole/book_v3.go).
//
// Its inputs are the plies-0..4 book (book_v3.jsonl) and the solve_v4 task
// results of each deeper ply (results/ for ply 5, results_ply6/ for ply 6,
// ...), or rows from opening-book/import_parquet.py. Each entry must describe
// a legal board and score every empty cell exactly once. The builder checks
// the ply, canonical hash, side to move, position score, and best move. A layer
// is complete when it holds every canonical position of its ply.
//
// The book is built in a staging directory and, unless -verify=false, checked
// by looking every source entry up again in all six orientations and comparing
// the result with the source entry. Only then does it replace
// -out. Replacing an existing book requires -force, and a book with fewer
// entries or a lower max ply is refused unless -allow-shrink is also passed.
//
// -dump=<cells> prints one position from the book in -out as JSON instead.
package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

const manifestName = "manifest.json"

func main() {
	book := flag.String("book", "../opening-book/book_v3.jsonl", "plies-0..4 opening book (JSONL)")
	results := flag.String("results", "../opening-book/results,../opening-book/results_ply6", "comma-separated solve_v4 results dirs (task_*.json); missing dirs are skipped")
	importRows := flag.String("import-rows", "", "directory of staged rows from import_parquet.py (replaces JSON inputs)")
	out := flag.String("out", "../black-hole-ts/public/books/solver6/v3", "output directory (manifest.json plus p<ply>/ shard dirs)")
	shardBytes := flag.Int("shard-bytes", 32<<10, "target maximum average shard size in bytes")
	workers := flag.Int("workers", runtime.NumCPU(), "parallel file readers")
	force := flag.Bool("force", false, "replace an existing book in -out")
	allowShrink := flag.Bool("allow-shrink", false, "with -force, replace a book even if the new one is smaller")
	verify := flag.Bool("verify", true, "look every source entry up in the new book before replacing -out")
	dump := flag.String("dump", "", "print the entry for these comma-separated cells from the book in -out, then exit")
	flag.Parse()

	var err error
	if *dump != "" {
		err = dumpEntry(*out, *dump)
	} else {
		err = run(options{
			book:        *book,
			results:     splitList(*results),
			importRows:  *importRows,
			out:         *out,
			shardBytes:  *shardBytes,
			workers:     max(*workers, 1),
			force:       *force,
			allowShrink: *allowShrink,
			verify:      *verify,
		})
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "build_book_v3:", err)
		os.Exit(1)
	}
}

type options struct {
	book        string
	results     []string
	importRows  string
	out         string
	shardBytes  int
	workers     int
	force       bool
	allowShrink bool
	verify      bool
}

func splitList(s string) []string {
	var out []string
	for _, part := range strings.Split(s, ",") {
		if part = strings.TrimSpace(part); part != "" {
			out = append(out, part)
		}
	}
	return out
}

// layer is one ply's entries while building: records of an 8-byte big-endian
// canonical hash followed by the packed move scores, then (once sorted) the
// shard files.
type layer struct {
	ply       int
	records   []byte
	entries   int
	shardBits int
	shards    [][]byte // indexed by shard; nil when empty
}

func (l *layer) buildRecordBytes() int {
	return 8 + blackhole.BookV3RecordBytes(l.ply) - blackhole.BookV3KeyBytes
}

func run(opt options) error {
	previous, err := checkOutputDir(opt.out, opt.force)
	if err != nil {
		return err
	}
	var files []string
	if opt.importRows != "" {
		files, err = listImportRows(opt.importRows)
	} else {
		files, err = listSources(opt.book, opt.results)
	}
	if err != nil {
		return err
	}

	layers, skipped, err := readLayers(files, opt.workers)
	if err != nil {
		return err
	}
	if skipped > 0 {
		fmt.Printf("skipped %d entries with another book version or use_win_loss=true\n", skipped)
	}
	if len(layers) == 0 {
		return errors.New("no book entries found")
	}

	maxPly := layers[len(layers)-1].ply
	expected := canonicalCounts(maxPly)
	manifest := blackhole.BookV3Manifest{
		Version:        blackhole.BookV3Version,
		Format:         blackhole.BookV3Format,
		KeyBytes:       blackhole.BookV3KeyBytes,
		ScoreBias:      blackhole.BookV3ScoreBias,
		MinPly:         layers[0].ply,
		MaxPly:         maxPly,
		CompleteMaxPly: -1,
	}
	for _, l := range layers {
		duplicates, err := sortLayer(l)
		if err != nil {
			return err
		}
		if err := shardLayer(l, opt.shardBytes); err != nil {
			return err
		}
		info := blackhole.BookV3Layer{
			Ply:          l.ply,
			Entries:      l.entries,
			Complete:     l.entries == expected[l.ply],
			ShardBits:    l.shardBits,
			RecordBytes:  blackhole.BookV3RecordBytes(l.ply),
			ShardEntries: make([]int, len(l.shards)),
		}
		if opt.importRows != "" && !info.Complete {
			return fmt.Errorf("imported ply %d has %d distinct positions, want %d", l.ply, l.entries, expected[l.ply])
		}
		for i, shard := range l.shards {
			info.ShardEntries[i] = len(shard) / info.RecordBytes
		}
		if info.Complete && manifest.CompleteMaxPly == l.ply-1 {
			manifest.CompleteMaxPly = l.ply
		}
		manifest.Layers = append(manifest.Layers, info)
		manifest.TotalEntries += l.entries
		manifest.TotalBytes += int64(l.entries * info.RecordBytes)
		status := "complete"
		if !info.Complete {
			status = fmt.Sprintf("partial, %d of %d", l.entries, expected[l.ply])
		}
		fmt.Printf("ply %d: %d entries (%s), %d duplicates dropped, %d shards of %d bits, %.1f MB\n",
			l.ply, l.entries, status, duplicates, len(l.shards), l.shardBits,
			float64(l.entries*info.RecordBytes)/1e6)
	}
	if err := checkNotShrinking(previous, &manifest, opt.allowShrink); err != nil {
		return err
	}
	manifest.BuildID = buildID(layers)

	staging := fmt.Sprintf("%s.staging-%d", filepath.Clean(opt.out), os.Getpid())
	if err := os.RemoveAll(staging); err != nil {
		return err
	}
	if err := writeBook(staging, layers, &manifest); err != nil {
		os.RemoveAll(staging)
		return err
	}
	if opt.verify {
		if err := verifyBook(files, layers, opt.workers); err != nil {
			os.RemoveAll(staging)
			return fmt.Errorf("verify: %w; %s left untouched", err, opt.out)
		}
	}
	if err := swapIn(staging, opt.out); err != nil {
		return err
	}
	fmt.Printf("wrote %d entries, %.1f MB, complete through ply %d, to %s\n",
		manifest.TotalEntries, float64(manifest.TotalBytes)/1e6, manifest.CompleteMaxPly, opt.out)
	return nil
}

// listSources returns the book file followed by every task file, sorted so
// the build is deterministic.
func listSources(book string, results []string) ([]string, error) {
	if _, err := os.Stat(book); err != nil {
		return nil, fmt.Errorf("book: %w", err)
	}
	files := []string{book}
	for _, dir := range results {
		entries, err := os.ReadDir(dir)
		if errors.Is(err, os.ErrNotExist) {
			fmt.Printf("warning: results dir %s not found; skipping it\n", dir)
			continue
		}
		if err != nil {
			return nil, err
		}
		var names []string
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), "task_") && strings.HasSuffix(e.Name(), ".json") {
				names = append(names, filepath.Join(dir, e.Name()))
			}
		}
		if len(names) == 0 {
			fmt.Printf("warning: no task_*.json files in %s\n", dir)
		}
		slices.Sort(names)
		files = append(files, names...)
	}
	return files, nil
}

// forEachEntry calls fn for every entry of every file, reading files in
// parallel. fn gets the index of the worker calling it, so it can keep
// per-worker state without locking.
func forEachEntry(files []string, workers int, fn func(worker int, e *blackhole.BookEntry, where string) error) error {
	jobs := make(chan string)
	errs := make(chan error, workers)
	var wg sync.WaitGroup
	var failed atomic.Bool
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for path := range jobs {
				if failed.Load() {
					continue
				}
				if err := readFile(path, func(e *blackhole.BookEntry, where string) error { return fn(w, e, where) }); err != nil {
					failed.Store(true)
					errs <- err
				}
			}
		}(w)
	}
	for _, path := range files {
		if failed.Load() {
			break
		}
		jobs <- path
	}
	close(jobs)
	wg.Wait()
	close(errs)
	return <-errs
}

func readFile(path string, fn func(e *blackhole.BookEntry, where string) error) error {
	if strings.HasSuffix(path, importRowsSuffix) {
		return readImportRows(path, fn)
	}
	if strings.HasSuffix(path, ".jsonl") {
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		for line := 1; sc.Scan(); line++ {
			if len(bytes.TrimSpace(sc.Bytes())) == 0 {
				continue
			}
			var e blackhole.BookEntry
			if err := json.Unmarshal(sc.Bytes(), &e); err != nil {
				return fmt.Errorf("%s:%d: %w", path, line, err)
			}
			if err := fn(&e, fmt.Sprintf("%s:%d", path, line)); err != nil {
				return err
			}
		}
		return sc.Err()
	}

	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var res struct {
		Entries []blackhole.BookEntry `json:"entries"`
	}
	if err := json.Unmarshal(data, &res); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	for i := range res.Entries {
		if err := fn(&res.Entries[i], fmt.Sprintf("%s entry %d", path, i)); err != nil {
			return err
		}
	}
	return nil
}

func usable(e *blackhole.BookEntry) bool {
	return e.Version == blackhole.OpeningBookVersion && !e.UseWinLoss
}

// readLayers converts every usable entry and groups the records by ply. It
// returns the layers in ply order with no gaps.
func readLayers(files []string, workers int) ([]*layer, int, error) {
	local := make([]map[int][]byte, workers)
	for i := range local {
		local[i] = map[int][]byte{}
	}
	var skipped atomic.Int64
	err := forEachEntry(files, workers, func(w int, e *blackhole.BookEntry, where string) error {
		if !usable(e) {
			skipped.Add(1)
			return nil
		}
		ply, rec, err := convertEntry(e)
		if err != nil {
			return fmt.Errorf("%s (hash %s): %w", where, e.Hash, err)
		}
		local[w][ply] = append(local[w][ply], rec...)
		return nil
	})
	if err != nil {
		return nil, 0, err
	}

	byPly := map[int]*layer{}
	for _, m := range local {
		for ply, recs := range m {
			l := byPly[ply]
			if l == nil {
				l = &layer{ply: ply}
				byPly[ply] = l
			}
			l.records = append(l.records, recs...)
		}
	}
	var layers []*layer
	for ply := 0; len(layers) < len(byPly); ply++ {
		l := byPly[ply]
		if l == nil {
			return nil, 0, fmt.Errorf("no entries at ply %d, but deeper plies have some", ply)
		}
		layers = append(layers, l)
	}
	return layers, int(skipped.Load()), nil
}

// convertEntry checks e and returns its ply and build record.
func convertEntry(e *blackhole.BookEntry) (int, []byte, error) {
	board, err := blackhole.BoardFromCells(e.Cells[:])
	if err != nil {
		return 0, nil, err
	}
	ply := int(board.Filled())
	if ply != int(e.Ply) {
		return 0, nil, fmt.Errorf("ply %d, but cells have %d pieces", e.Ply, ply)
	}
	if board.IsGameOver() {
		return 0, nil, errors.New("game is over")
	}
	if e.NextMove != board.NextMove() {
		return 0, nil, fmt.Errorf("next_move %d, want %d", e.NextMove, board.NextMove())
	}
	hash, err := strconv.ParseUint(e.Hash, 16, 64)
	if err != nil {
		return 0, nil, fmt.Errorf("bad hash: %w", err)
	}
	if hash != board.CanonicalHash() {
		return 0, nil, fmt.Errorf("cells hash to %016x", board.CanonicalHash())
	}

	var scores [blackhole.CellCount]int
	var present [blackhole.CellCount]bool
	cells := board.Cells()
	best := 0
	for i, m := range e.Moves {
		if m.Move < 0 || int(m.Move) >= blackhole.CellCount || cells[m.Move] != 0 {
			return 0, nil, fmt.Errorf("move %d is not an empty cell", m.Move)
		}
		if present[m.Move] {
			return 0, nil, fmt.Errorf("move %d is listed twice", m.Move)
		}
		present[m.Move] = true
		scores[m.Move] = m.Score
		if i == 0 || (board.NextMove() > 0 && m.Score > best) || (board.NextMove() < 0 && m.Score < best) {
			best = m.Score
		}
	}
	if len(e.Moves) != blackhole.CellCount-ply {
		return 0, nil, fmt.Errorf("%d moves, want %d", len(e.Moves), blackhole.CellCount-ply)
	}
	if e.Score != best {
		return 0, nil, fmt.Errorf("score %d, but the best move scores %d", e.Score, best)
	}
	if e.BestMove < 0 || int(e.BestMove) >= blackhole.CellCount || !present[e.BestMove] || scores[e.BestMove] != best {
		return 0, nil, fmt.Errorf("best_move %d is not an optimal move", e.BestMove)
	}

	rec := make([]byte, 8, 8+blackhole.BookV3RecordBytes(ply)-blackhole.BookV3KeyBytes)
	putUint64(rec, hash)
	rec, _, err = blackhole.AppendBookV3Scores(rec, board, func(mv int8) (int, bool) {
		return scores[mv], present[mv]
	})
	return ply, rec, err
}

func putUint64(dst []byte, v uint64) {
	for i := 0; i < 8; i++ {
		dst[i] = byte(v >> (56 - 8*i))
	}
}

func getUint64(src []byte) uint64 {
	var v uint64
	for i := 0; i < 8; i++ {
		v = v<<8 | uint64(src[i])
	}
	return v
}

// sortLayer sorts l's records by hash and drops exact duplicates (the same
// position from two sources). Two records for one hash with different scores
// are an error.
func sortLayer(l *layer) (int, error) {
	rb := l.buildRecordBytes()
	n := len(l.records) / rb
	recs := make([][]byte, n)
	for i := range recs {
		recs[i] = l.records[i*rb : (i+1)*rb]
	}
	slices.SortFunc(recs, func(a, b []byte) int { return bytes.Compare(a[:8], b[:8]) })

	sorted := make([]byte, 0, len(l.records))
	duplicates := 0
	for i, rec := range recs {
		if i > 0 && bytes.Equal(rec[:8], recs[i-1][:8]) {
			if !bytes.Equal(rec, recs[i-1]) {
				return 0, fmt.Errorf("ply %d: hash %016x has two different sets of move scores", l.ply, getUint64(rec))
			}
			duplicates++
			continue
		}
		sorted = append(sorted, rec...)
	}
	l.records = sorted
	l.entries = len(sorted) / rb
	return duplicates, nil
}

// shardLayer picks the smallest shard count (a power of 16) that keeps the
// average shard under target bytes, splits l's records into shards and sorts
// each shard by key.
func shardLayer(l *layer, target int) error {
	rec := blackhole.BookV3RecordBytes(l.ply)
	l.shardBits = 0
	for l.shardBits < 16 && l.entries*rec > target<<l.shardBits {
		l.shardBits += 4
	}
	l.shards = make([][]byte, 1<<l.shardBits)

	rb := l.buildRecordBytes()
	for i := 0; i < l.entries; i++ {
		r := l.records[i*rb : (i+1)*rb]
		hash := getUint64(r)
		shard := blackhole.BookV3ShardIndex(hash, l.shardBits)
		out := make([]byte, rec)
		blackhole.PutBookV3Key(out, hash, l.shardBits)
		copy(out[blackhole.BookV3KeyBytes:], r[8:])
		l.shards[shard] = append(l.shards[shard], out...)
	}
	l.records = nil

	kb := blackhole.BookV3KeyBytes
	for shard, data := range l.shards {
		recs := make([][]byte, len(data)/rec)
		for i := range recs {
			recs[i] = data[i*rec : (i+1)*rec]
		}
		slices.SortFunc(recs, func(a, b []byte) int { return bytes.Compare(a[:kb], b[:kb]) })
		sorted := make([]byte, 0, len(data))
		for i, r := range recs {
			if i > 0 && bytes.Equal(r[:kb], recs[i-1][:kb]) {
				return fmt.Errorf("ply %d: two positions share a key in shard %d; use more key bytes", l.ply, shard)
			}
			sorted = append(sorted, r...)
		}
		l.shards[shard] = sorted
	}
	return nil
}

// canonicalCounts returns the number of canonical positions at each ply up to
// maxPly, by expanding one representative of every position level by level.
func canonicalCounts(maxPly int) []int {
	counts := []int{1}
	level := [][]int8{nil}
	for ply := 1; ply <= maxPly; ply++ {
		seen := map[uint64]struct{}{}
		var next [][]int8
		for _, line := range level {
			b := blackhole.NewMutableBoard()
			for _, mv := range line {
				b.Play(mv)
			}
			for _, mv := range b.EmptyIndices() {
				b.Play(mv)
				h := b.CanonicalHash()
				if _, ok := seen[h]; !ok {
					seen[h] = struct{}{}
					if ply < maxPly {
						next = append(next, append(slices.Clone(line), mv))
					}
				}
				b.Undo()
			}
		}
		counts = append(counts, len(seen))
		level = next
	}
	return counts
}

// verifyBook looks every source entry up in the built shards in all six
// orientations and compares the move scores with the source entry.
func verifyBook(files []string, layers []*layer, workers int) error {
	var checked atomic.Int64
	err := forEachEntry(files, workers, func(_ int, e *blackhole.BookEntry, where string) error {
		if !usable(e) {
			return nil
		}
		hash, _ := strconv.ParseUint(e.Hash, 16, 64)
		l := layers[e.Ply]
		shard := l.shards[blackhole.BookV3ShardIndex(hash, l.shardBits)]
		for s := 0; s < blackhole.SymmetryCount; s++ {
			cells := blackhole.SymmetricCells(e.Cells, s)
			board, err := blackhole.BoardFromCells(cells[:])
			if err != nil {
				return fmt.Errorf("%s: %w", where, err)
			}
			want, ok := blackhole.TransformBookEntryForBoard(*e, board)
			if !ok {
				return fmt.Errorf("%s: source lookup failed in orientation %d", where, s)
			}
			got, ok := blackhole.LookupBookV3(board, l.shardBits, shard)
			if !ok {
				return fmt.Errorf("%s: missing from the new book in orientation %d", where, s)
			}
			if err := sameScores(want, got); err != nil {
				return fmt.Errorf("%s orientation %d: %w", where, s, err)
			}
		}
		checked.Add(1)
		return nil
	})
	if err == nil {
		fmt.Printf("verified %d entries in all %d orientations\n", checked.Load(), blackhole.SymmetryCount)
	}
	return err
}

func sameScores(want, got blackhole.BookEntry) error {
	if len(got.Moves) != len(want.Moves) {
		return fmt.Errorf("%d moves, want %d", len(got.Moves), len(want.Moves))
	}
	scores := map[int8]int{}
	for _, m := range want.Moves {
		scores[m.Move] = m.Score
	}
	for _, m := range got.Moves {
		if w, ok := scores[m.Move]; !ok || w != m.Score {
			return fmt.Errorf("move %d scores %d, want %d", m.Move, m.Score, w)
		}
	}
	if got.Score != want.Score || scores[got.BestMove] != want.Score {
		return fmt.Errorf("score %d best move %d, want score %d", got.Score, got.BestMove, want.Score)
	}
	return nil
}

// buildID digests every shard's path and contents.
func buildID(layers []*layer) string {
	h := sha256.New()
	for _, l := range layers {
		for shard, data := range l.shards {
			if len(data) > 0 {
				fmt.Fprintf(h, "%s %d\n", blackhole.BookV3ShardPath(l.ply, l.shardBits, shard), len(data))
				h.Write(data)
			}
		}
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

func writeBook(dir string, layers []*layer, manifest *blackhole.BookV3Manifest) error {
	for _, l := range layers {
		for shard, data := range l.shards {
			if len(data) == 0 {
				continue
			}
			path := filepath.Join(dir, blackhole.BookV3ShardPath(l.ply, l.shardBits, shard))
			if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
				return err
			}
			if err := os.WriteFile(path, data, 0o644); err != nil {
				return err
			}
		}
	}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, manifestName), append(data, '\n'), 0o644)
}

var generatedDir = regexp.MustCompile(`^p[0-9]+$`)

// checkOutputDir refuses to touch a directory with files this command did not
// write, and returns the existing manifest (nil when there is no book yet).
func checkOutputDir(dir string, force bool) (*blackhole.BookV3Manifest, error) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) || (err == nil && len(entries) == 0) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !force {
		return nil, fmt.Errorf("%s already has a book; pass -force to replace it", dir)
	}
	for _, e := range entries {
		ok := e.Name() == manifestName && !e.IsDir()
		if e.IsDir() && generatedDir.MatchString(e.Name()) {
			ok = true
			shards, err := os.ReadDir(filepath.Join(dir, e.Name()))
			if err != nil {
				return nil, err
			}
			for _, s := range shards {
				if s.IsDir() || !strings.HasSuffix(s.Name(), ".bin") {
					ok = false
				}
			}
		}
		if !ok {
			return nil, fmt.Errorf("%s contains files this command did not write (%s); refusing to replace it", dir, e.Name())
		}
	}
	data, err := os.ReadFile(filepath.Join(dir, manifestName))
	if err != nil {
		return nil, nil
	}
	var m blackhole.BookV3Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, nil
	}
	return &m, nil
}

// checkNotShrinking refuses a smaller book: that almost always means a missing
// results dir, not an intentional change.
func checkNotShrinking(previous, next *blackhole.BookV3Manifest, allow bool) error {
	if previous == nil {
		return nil
	}
	var problems []string
	if next.TotalEntries < previous.TotalEntries {
		problems = append(problems, fmt.Sprintf("totalEntries %d -> %d", previous.TotalEntries, next.TotalEntries))
	}
	if next.MaxPly < previous.MaxPly {
		problems = append(problems, fmt.Sprintf("maxPly %d -> %d", previous.MaxPly, next.MaxPly))
	}
	if next.CompleteMaxPly < previous.CompleteMaxPly {
		problems = append(problems, fmt.Sprintf("completeMaxPly %d -> %d", previous.CompleteMaxPly, next.CompleteMaxPly))
	}
	if len(problems) == 0 {
		return nil
	}
	msg := "new book is smaller than the existing one (" + strings.Join(problems, ", ") + ")"
	if !allow {
		return errors.New(msg + "; pass -allow-shrink to replace it anyway")
	}
	fmt.Println("warning:", msg+"; replacing anyway")
	return nil
}

func swapIn(staging, out string) error {
	if _, err := os.Stat(out); errors.Is(err, os.ErrNotExist) {
		if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
			return err
		}
		return os.Rename(staging, out)
	}
	retired := fmt.Sprintf("%s.old-%d", filepath.Clean(out), os.Getpid())
	if err := os.Rename(out, retired); err != nil {
		return err
	}
	if err := os.Rename(staging, out); err != nil {
		return err
	}
	return os.RemoveAll(retired)
}

func dumpEntry(dir, cellList string) error {
	parts := splitList(cellList)
	cells := make([]int8, len(parts))
	for i, p := range parts {
		v, err := strconv.Atoi(p)
		if err != nil {
			return fmt.Errorf("cell %d: %w", i, err)
		}
		cells[i] = int8(v)
	}
	board, err := blackhole.BoardFromCells(cells)
	if err != nil {
		return err
	}
	data, err := os.ReadFile(filepath.Join(dir, manifestName))
	if err != nil {
		return err
	}
	var m blackhole.BookV3Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return err
	}
	ply := int(board.Filled())
	idx := slices.IndexFunc(m.Layers, func(l blackhole.BookV3Layer) bool { return l.Ply == ply })
	if idx < 0 {
		return fmt.Errorf("the book has no ply-%d layer", ply)
	}
	l := m.Layers[idx]
	shard := blackhole.BookV3ShardIndex(board.CanonicalHash(), l.ShardBits)
	var shardData []byte
	if l.ShardEntries[shard] > 0 {
		if shardData, err = os.ReadFile(filepath.Join(dir, blackhole.BookV3ShardPath(ply, l.ShardBits, shard))); err != nil {
			return err
		}
	}
	entry, ok := blackhole.LookupBookV3(board, l.ShardBits, shardData)
	if !ok {
		return fmt.Errorf("position %016x is not in the book", board.CanonicalHash())
	}
	enc := json.NewEncoder(os.Stdout)
	return enc.Encode(entry)
}
