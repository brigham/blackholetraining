package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type server struct {
	dir        string
	bookFile   string
	statusFile string
	depth      int

	mu            sync.Mutex
	bookMod       time.Time
	progressMod   time.Time
	statusMod     time.Time
	entries       map[string]blackhole.BookEntry
	progress      map[string][]blackhole.BookProgressEntry
	status        json.RawMessage
	statusDepth   int
	subtreeTotals map[subtreeKey]work
	shallowTotals map[subtreeKey]work
}

type subtreeKey struct {
	hash  string
	depth int
}

type work struct {
	Resolved int `json:"resolved"`
	Total    int `json:"total"`
}

type stateResponse struct {
	Rows           int             `json:"rows"`
	CellCount      int             `json:"cell_count"`
	Depth          int             `json:"depth"`
	Path           []int8          `json:"path"`
	Ply            int             `json:"ply"`
	NextMove       int8            `json:"next_move"`
	Score          int             `json:"score"`
	Hash           string          `json:"hash"`
	Summary        work            `json:"summary"`
	ShallowSummary work            `json:"shallow_summary"`
	CanonicalKids  int             `json:"canonical_children"`
	Cells          []cellView      `json:"cells"`
	Groups         []groupView     `json:"groups"`
	Status         json.RawMessage `json:"status,omitempty"`
	GeneratedAt    string          `json:"generated_at"`
}

type cellView struct {
	Index       int8    `json:"index"`
	Row         int     `json:"row"`
	Col         int     `json:"col"`
	Value       int8    `json:"value"`
	Playable    bool    `json:"playable"`
	Group       string  `json:"group,omitempty"`
	Canonical   bool    `json:"canonical"`
	Resolved    int     `json:"resolved"`
	Total       int     `json:"total"`
	Percent     float64 `json:"percent"`
	Active      bool    `json:"active,omitempty"`
	NextPath    []int8  `json:"next_path,omitempty"`
	Equivalents []int8  `json:"equivalents,omitempty"`
}

type groupView struct {
	ID          string  `json:"id"`
	Move        int8    `json:"move"`
	Moves       []int8  `json:"moves"`
	Resolved    int     `json:"resolved"`
	Total       int     `json:"total"`
	Percent     float64 `json:"percent"`
	Active      bool    `json:"active"`
	Complete    bool    `json:"complete"`
	ChildHash   string  `json:"child_hash"`
	ChildPly    int     `json:"child_ply"`
	Description string  `json:"description"`
}

type childGroup struct {
	hash  string
	moves []int8
}

func main() {
	var addr string
	var dir string
	var bookFile string
	var statusFile string
	var depth int
	flag.StringVar(&addr, "addr", "127.0.0.1:8787", "HTTP listen address")
	flag.StringVar(&dir, "dir", ".", "directory containing synced status/book files")
	flag.StringVar(&bookFile, "book", "book_v3.jsonl", "opening book JSONL filename")
	flag.StringVar(&statusFile, "status", "status_v3.json", "solver status JSON filename")
	flag.IntVar(&depth, "depth", -1, "opening book depth; -1 reads it from status")
	flag.Parse()

	s := &server{
		dir:           dir,
		bookFile:      bookFile,
		statusFile:    statusFile,
		depth:         depth,
		statusDepth:   -1,
		entries:       make(map[string]blackhole.BookEntry),
		progress:      make(map[string][]blackhole.BookProgressEntry),
		subtreeTotals: make(map[subtreeKey]work),
		shallowTotals: make(map[subtreeKey]work),
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", s.handleIndex)
	mux.HandleFunc("/api/state", s.handleState)
	mux.HandleFunc("/api/raw-status", s.handleRawStatus)

	log.Printf("book visualizer listening on http://%s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}

func (s *server) handleIndex(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write([]byte(indexHTML))
}

func (s *server) handleRawStatus(w http.ResponseWriter, r *http.Request) {
	if err := s.reload(); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.mu.Lock()
	status := append(json.RawMessage(nil), s.status...)
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if len(status) == 0 {
		_, _ = w.Write([]byte(`{}`))
		return
	}
	_, _ = w.Write(status)
}

func (s *server) handleState(w http.ResponseWriter, r *http.Request) {
	if err := s.reload(); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	path, err := parsePath(r.URL.Query().Get("path"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	board, err := boardFromPath(path)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	s.mu.Lock()
	resp := s.stateLocked(board, path)
	s.mu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	if err := enc.Encode(resp); err != nil {
		log.Printf("encode state: %v", err)
	}
}

func (s *server) reload() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	statusPath := filepath.Join(s.dir, s.statusFile)
	statusInfo, statusErr := os.Stat(statusPath)
	if statusErr == nil && statusInfo.ModTime().After(s.statusMod) {
		data, err := os.ReadFile(statusPath)
		if err != nil {
			return err
		}
		s.status = data
		s.statusMod = statusInfo.ModTime()
		s.statusDepth = depthFromStatus(data)
	}

	bookPath := filepath.Join(s.dir, s.bookFile)
	bookInfo, bookErr := os.Stat(bookPath)
	progressPath := bookPath + ".progress.jsonl"
	progressInfo, progressErr := os.Stat(progressPath)
	bookChanged := bookErr == nil && bookInfo.ModTime().After(s.bookMod)
	progressChanged := progressErr == nil && progressInfo.ModTime().After(s.progressMod)
	if !bookChanged && !progressChanged {
		return nil
	}

	if bookChanged {
		entries, err := readBookEntries(bookPath)
		if err != nil {
			return err
		}
		s.entries = entries
		s.bookMod = bookInfo.ModTime()
	}
	if progressChanged {
		progress, err := readBookProgress(progressPath)
		if err != nil {
			return err
		}
		s.progress = progress
		s.progressMod = progressInfo.ModTime()
	}
	s.subtreeTotals = make(map[subtreeKey]work)
	s.shallowTotals = make(map[subtreeKey]work)
	return nil
}

func (s *server) effectiveDepthLocked() int {
	if s.depth >= 0 {
		return s.depth
	}
	if s.statusDepth >= 0 {
		return s.statusDepth
	}
	return 4
}

func (s *server) stateLocked(board *blackhole.MutableBoard, path []int8) stateResponse {
	depth := s.effectiveDepthLocked()
	hash := hashString(board)
	groups := s.childGroups(board)
	activePrefixes := s.activePrefixesLocked()
	status := append(json.RawMessage(nil), s.status...)

	groupViews := make([]groupView, 0, len(groups))
	cellByIndex := make(map[int8]*cellView, blackhole.CellCount)
	cells := board.Cells()
	for idx := int8(0); idx < blackhole.CellCount; idx++ {
		row, col := rowCol(idx)
		view := cellView{
			Index: int8(idx),
			Row:   row,
			Col:   col,
			Value: cells[idx],
		}
		cellByIndex[idx] = &view
	}

	for groupIndex, group := range groups {
		move := group.moves[0]
		child := board.Clone()
		child.Play(move)
		childWork := s.subtreeWorkLocked(child, depth)
		active := pathHasAnyPrefix(appendPath(path, move), activePrefixes)
		gid := fmt.Sprintf("g%d", groupIndex+1)
		percent := percent(childWork)
		gv := groupView{
			ID:          gid,
			Move:        move,
			Moves:       append([]int8(nil), group.moves...),
			Resolved:    childWork.Resolved,
			Total:       childWork.Total,
			Percent:     percent,
			Active:      active,
			Complete:    childWork.Total > 0 && childWork.Resolved >= childWork.Total,
			ChildHash:   group.hash,
			ChildPly:    int(child.Filled()),
			Description: fmt.Sprintf("%d/%d durable units", childWork.Resolved, childWork.Total),
		}
		groupViews = append(groupViews, gv)
		for _, groupMove := range group.moves {
			cell := cellByIndex[groupMove]
			cell.Playable = true
			cell.Group = gid
			cell.Canonical = groupMove == move
			cell.Resolved = childWork.Resolved
			cell.Total = childWork.Total
			cell.Percent = percent
			cell.Active = active
			cell.NextPath = appendPath(path, groupMove)
			cell.Equivalents = append([]int8(nil), group.moves...)
		}
	}

	cellViews := make([]cellView, 0, blackhole.CellCount)
	for idx := int8(0); idx < blackhole.CellCount; idx++ {
		cellViews = append(cellViews, *cellByIndex[idx])
	}

	return stateResponse{
		Rows:           blackhole.BoardRows,
		CellCount:      blackhole.CellCount,
		Depth:          depth,
		Path:           copyPath(path),
		Ply:            int(board.Filled()),
		NextMove:       board.NextMove(),
		Score:          board.Score(),
		Hash:           hash,
		Summary:        s.subtreeWorkLocked(board, depth),
		ShallowSummary: s.shallowWorkLocked(board, depth),
		CanonicalKids:  len(groups),
		Cells:          cellViews,
		Groups:         groupViews,
		Status:         status,
		GeneratedAt:    time.Now().Format(time.RFC3339),
	}
}

func (s *server) subtreeWorkLocked(board *blackhole.MutableBoard, depth int) work {
	if int(board.Filled()) >= depth {
		return s.frontierWorkLocked(board)
	}

	key := subtreeKey{hash: hashString(board), depth: depth}
	if cached, ok := s.subtreeTotals[key]; ok {
		return cached
	}

	var total work
	for _, group := range s.childGroups(board) {
		child := board.Clone()
		child.Play(group.moves[0])
		total = addWork(total, s.subtreeWorkLocked(child, depth))
	}
	s.subtreeTotals[key] = total
	return total
}

// shallowWorkLocked counts the interior (ply < depth) book entries that
// subtreeWorkLocked ignores. Each interior canonical node is one durable unit,
// resolved once its entry has actually been written to the book. These entries
// are produced in a cheap final pass after the frontier is solved, so tracking
// them separately keeps the headline from reading "complete" while plies 0..d-1
// are still missing.
func (s *server) shallowWorkLocked(board *blackhole.MutableBoard, depth int) work {
	if int(board.Filled()) >= depth {
		return work{}
	}

	hash := hashString(board)
	key := subtreeKey{hash: hash, depth: depth}
	if cached, ok := s.shallowTotals[key]; ok {
		return cached
	}

	total := work{Total: 1}
	if _, ok := s.entries[hash]; ok {
		total.Resolved = 1
	}
	for _, group := range s.childGroups(board) {
		child := board.Clone()
		child.Play(group.moves[0])
		total = addWork(total, s.shallowWorkLocked(child, depth))
	}
	s.shallowTotals[key] = total
	return total
}

func (s *server) frontierWorkLocked(board *blackhole.MutableBoard) work {
	moves := board.EmptyIndices()
	total := len(moves)
	if total == 0 {
		return work{}
	}

	hash := hashString(board)
	if entry, ok := s.entries[hash]; ok {
		if transformed, ok := blackhole.TransformBookEntryForBoard(entry, board); ok {
			resolved := len(transformed.Moves)
			if resolved > total {
				resolved = total
			}
			return work{Resolved: resolved, Total: total}
		}
		return work{Resolved: total, Total: total}
	}

	resolvedMoves := make(map[int8]struct{})
	for _, entry := range s.progress[hash] {
		move, ok := blackhole.TransformBookProgressMoveForBoard(entry, board)
		if !ok {
			continue
		}
		resolvedMoves[move] = struct{}{}
	}
	resolved := len(resolvedMoves)
	if resolved > total {
		resolved = total
	}
	return work{Resolved: resolved, Total: total}
}

func (s *server) childGroups(board *blackhole.MutableBoard) []childGroup {
	byHash := make(map[string][]int8)
	for _, move := range board.EmptyIndices() {
		child := board.Clone()
		child.Play(move)
		hash := hashString(child)
		byHash[hash] = append(byHash[hash], move)
	}

	hashes := make([]string, 0, len(byHash))
	for hash := range byHash {
		hashes = append(hashes, hash)
	}
	sort.Slice(hashes, func(i, j int) bool {
		a, b := byHash[hashes[i]], byHash[hashes[j]]
		if len(a) != len(b) {
			return len(a) > len(b)
		}
		return a[0] < b[0]
	})

	groups := make([]childGroup, 0, len(hashes))
	for _, hash := range hashes {
		moves := byHash[hash]
		sort.Slice(moves, func(i, j int) bool { return moves[i] < moves[j] })
		groups = append(groups, childGroup{hash: hash, moves: moves})
	}
	return groups
}

func (s *server) activePrefixesLocked() [][]int8 {
	if len(s.status) == 0 {
		return nil
	}
	var parsed struct {
		Book struct {
			CurrentLine    []int8 `json:"current_line"`
			ActiveChildren []struct {
				Line []int8 `json:"line"`
				Move int8   `json:"move"`
			} `json:"active_children"`
		} `json:"book"`
	}
	if err := json.Unmarshal(s.status, &parsed); err != nil {
		return nil
	}
	var prefixes [][]int8
	if len(parsed.Book.CurrentLine) > 0 {
		prefixes = append(prefixes, append([]int8(nil), parsed.Book.CurrentLine...))
	}
	for _, child := range parsed.Book.ActiveChildren {
		prefixes = append(prefixes, appendPath(child.Line, child.Move))
	}
	return prefixes
}

func readBookEntries(filename string) (map[string]blackhole.BookEntry, error) {
	entries := make(map[string]blackhole.BookEntry)
	if _, err := os.Stat(filename); errors.Is(err, os.ErrNotExist) {
		return entries, nil
	}
	f, err := os.Open(filename)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 1024), 16<<20)
	line := 0
	for scanner.Scan() {
		line++
		if strings.TrimSpace(scanner.Text()) == "" {
			continue
		}
		var entry blackhole.BookEntry
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			return nil, fmt.Errorf("%s:%d: %w", filename, line, err)
		}
		if entry.Version != blackhole.OpeningBookVersion {
			continue
		}
		entries[strings.ToLower(entry.Hash)] = entry
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return entries, nil
}

func readBookProgress(filename string) (map[string][]blackhole.BookProgressEntry, error) {
	progress := make(map[string][]blackhole.BookProgressEntry)
	if _, err := os.Stat(filename); errors.Is(err, os.ErrNotExist) {
		return progress, nil
	}
	f, err := os.Open(filename)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 1024), 16<<20)
	line := 0
	for scanner.Scan() {
		line++
		if strings.TrimSpace(scanner.Text()) == "" {
			continue
		}
		var entry blackhole.BookProgressEntry
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			return nil, fmt.Errorf("%s:%d: %w", filename, line, err)
		}
		if entry.Version != blackhole.OpeningBookVersion {
			continue
		}
		hash := strings.ToLower(entry.ParentHash)
		progress[hash] = append(progress[hash], entry)
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return progress, nil
}

func boardFromPath(path []int8) (*blackhole.MutableBoard, error) {
	board := blackhole.NewMutableBoard()
	for _, move := range path {
		if move < 0 || int(move) >= blackhole.CellCount {
			return nil, fmt.Errorf("cell %d is outside 0..%d", move, blackhole.CellCount-1)
		}
		if board.Mask()&(uint32(1)<<uint(move)) == 0 {
			return nil, fmt.Errorf("cell %d is already filled in path %v", move, path)
		}
		if board.IsGameOver() {
			return nil, fmt.Errorf("path is past game-over ply")
		}
		board.Play(move)
	}
	return board, nil
}

func parsePath(value string) ([]int8, error) {
	if strings.TrimSpace(value) == "" {
		return nil, nil
	}
	parts := strings.Split(value, ",")
	path := make([]int8, 0, len(parts))
	for _, part := range parts {
		n, err := strconv.Atoi(strings.TrimSpace(part))
		if err != nil {
			return nil, fmt.Errorf("invalid path cell %q", part)
		}
		path = append(path, int8(n))
	}
	return path, nil
}

func depthFromStatus(data []byte) int {
	var parsed struct {
		Book struct {
			Depth *int `json:"depth"`
		} `json:"book"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return -1
	}
	if parsed.Book.Depth == nil {
		return -1
	}
	return *parsed.Book.Depth
}

func hashString(board *blackhole.MutableBoard) string {
	return fmt.Sprintf("%016x", board.CanonicalHash())
}

func percent(w work) float64 {
	if w.Total <= 0 {
		return 0
	}
	return math.Round(float64(w.Resolved)/float64(w.Total)*1000) / 10
}

func addWork(a, b work) work {
	return work{Resolved: a.Resolved + b.Resolved, Total: a.Total + b.Total}
}

func rowCol(idx int8) (int, int) {
	n := int(idx)
	row := 0
	for n > row {
		n -= row + 1
		row++
	}
	return row, n
}

func appendPath(path []int8, moves ...int8) []int8 {
	next := make([]int8, 0, len(path)+len(moves))
	next = append(next, path...)
	next = append(next, moves...)
	return next
}

func copyPath(path []int8) []int8 {
	if len(path) == 0 {
		return []int8{}
	}
	return append([]int8(nil), path...)
}

func pathHasAnyPrefix(path []int8, prefixes [][]int8) bool {
	for _, prefix := range prefixes {
		if len(prefix) < len(path) {
			continue
		}
		match := true
		for i := range path {
			if path[i] != prefix[i] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

const indexHTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Black Hole Book Progress</title>
<style>
:root {
  color-scheme: light;
  --bg: #f6f7f9;
  --panel: #ffffff;
  --text: #18212f;
  --muted: #667085;
  --line: #d8dee8;
  --blue: #2563eb;
  --green: #16865a;
  --amber: #b7791f;
  --red: #c24135;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--bg);
  color: var(--text);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}
h1 {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0;
}
button {
  border: 1px solid var(--line);
  background: #fff;
  color: var(--text);
  height: 34px;
  padding: 0 12px;
  border-radius: 6px;
  font: inherit;
  cursor: pointer;
}
button:hover { border-color: #9aa6b8; }
.layout {
  display: grid;
  grid-template-columns: minmax(430px, 1fr) 380px;
  gap: 18px;
  padding: 18px;
}
.panel {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 8px;
  min-width: 0;
}
.board-panel {
  padding: 12px;
}
#board {
  display: block;
  width: 100%;
  height: min(76vh, 760px);
  min-height: 480px;
}
.side {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.section {
  padding: 14px;
}
.section + .section {
  border-top: 1px solid var(--line);
}
.label {
  color: var(--muted);
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: .04em;
  margin-bottom: 8px;
}
.metric {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 14px;
  margin: 7px 0;
}
.metric strong { font-variant-numeric: tabular-nums; }
.bar {
  height: 10px;
  border-radius: 999px;
  background: #e8edf5;
  overflow: hidden;
  margin-top: 8px;
}
.bar > div {
  height: 100%;
  width: 0;
  background: var(--blue);
}
.breadcrumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.group {
  display: grid;
  grid-template-columns: 48px 1fr auto;
  gap: 10px;
  align-items: center;
  padding: 8px 0;
  border-bottom: 1px solid #eef1f6;
}
.group:last-child { border-bottom: 0; }
.moves {
  color: var(--muted);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.percent {
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}
.cell {
  cursor: default;
}
.cell.playable {
  cursor: pointer;
}
.cell.playable:hover circle {
  stroke-width: 3;
  stroke: #111827;
}
.cell.active circle {
  stroke-width: 4;
  stroke: #2563eb;
}
.cell text {
  pointer-events: none;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
}
.cell .sub {
  font-size: 10px;
  font-weight: 700;
}
.cell .main {
  font-size: 15px;
}
.footer {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
}
@media (max-width: 900px) {
  .layout {
    grid-template-columns: 1fr;
  }
  #board {
    height: 62vh;
  }
}
</style>
</head>
<body>
<header>
  <h1>Black Hole Book Progress</h1>
  <div>
    <button id="back">Back</button>
    <button id="root">Root</button>
    <button id="refresh">Refresh</button>
  </div>
</header>
<main class="layout">
  <section class="panel board-panel">
    <svg id="board" role="img" aria-label="Book progress board"></svg>
  </section>
  <aside class="side">
    <section class="panel">
      <div class="section">
        <div class="label">Position</div>
        <div class="metric"><span>Ply</span><strong id="ply">0</strong></div>
        <div class="metric"><span>Depth</span><strong id="depth">0</strong></div>
        <div class="metric"><span>Canonical children</span><strong id="kids">0</strong></div>
        <div class="metric"><span>Hash</span><strong id="hash">n/a</strong></div>
        <div class="breadcrumbs" id="crumbs"></div>
      </div>
      <div class="section">
        <div class="label">Durable Work</div>
        <div class="metric"><span>Frontier resolved</span><strong id="resolved">0 / 0</strong></div>
        <div class="metric"><span>Shallow book</span><strong id="shallow">0 / 0</strong></div>
        <div class="metric"><span>Complete</span><strong id="complete">0%</strong></div>
        <div class="bar"><div id="summaryBar"></div></div>
      </div>
    </section>
    <section class="panel">
      <div class="section">
        <div class="label">Child Groups</div>
        <div id="groups"></div>
      </div>
    </section>
    <section class="panel">
      <div class="section footer">
        Each clickable cell represents a canonical child group. Percentages are durable progress: completed frontier entries count fully, and deepest-ply progress records count as completed child evaluations. "Shallow book" tracks the interior (ply 0..depth-1) entries, written in a final pass after the frontier is solved; completion requires both reaching 100%.
      </div>
    </section>
  </aside>
</main>
<script>
let path = [];

const els = {
  board: document.getElementById('board'),
  ply: document.getElementById('ply'),
  depth: document.getElementById('depth'),
  kids: document.getElementById('kids'),
  hash: document.getElementById('hash'),
  crumbs: document.getElementById('crumbs'),
  resolved: document.getElementById('resolved'),
  shallow: document.getElementById('shallow'),
  complete: document.getElementById('complete'),
  summaryBar: document.getElementById('summaryBar'),
  groups: document.getElementById('groups')
};

document.getElementById('back').addEventListener('click', () => {
  path.pop();
  load();
});
document.getElementById('root').addEventListener('click', () => {
  path = [];
  load();
});
document.getElementById('refresh').addEventListener('click', load);

async function load() {
  const qs = path.length ? '?path=' + encodeURIComponent(path.join(',')) : '';
  const res = await fetch('/api/state' + qs, {cache: 'no-store'});
  if (!res.ok) {
    alert(await res.text());
    return;
  }
  render(await res.json());
}

function render(state) {
  els.ply.textContent = state.ply;
  els.depth.textContent = state.depth;
  els.kids.textContent = state.canonical_children;
  els.hash.textContent = state.hash.slice(0, 10);
  els.resolved.textContent = fmtInt(state.summary.resolved) + ' / ' + fmtInt(state.summary.total);
  const pct = pctOf(state.summary);
  const shallow = state.shallow_summary || {resolved: 0, total: 0};
  const shallowPct = pctOf(shallow);
  const shallowDone = shallow.total === 0 || shallow.resolved >= shallow.total;
  const frontierDone = state.summary.total > 0 && state.summary.resolved >= state.summary.total;
  els.shallow.textContent = fmtInt(shallow.resolved) + ' / ' + fmtInt(shallow.total) +
    ' (' + shallowPct.toFixed(1) + '%)';
  // Don't claim a bare 100% while the shallow (ply 0..depth-1) entries are still
  // unwritten: the frontier can be fully solved well before that final pass runs.
  if (frontierDone && !shallowDone) {
    els.complete.textContent = 'frontier 100% · shallow ' + shallowPct.toFixed(1) + '%';
  } else {
    els.complete.textContent = pct.toFixed(1) + '%';
  }
  const overallDone = frontierDone && shallowDone;
  els.summaryBar.style.width = pct + '%';
  els.summaryBar.style.background = colorFor(overallDone ? 100 : Math.min(pct, 99.9));

  els.crumbs.innerHTML = '';
  const root = document.createElement('button');
  root.textContent = 'root';
  root.addEventListener('click', () => { path = []; load(); });
  els.crumbs.append(root);
  state.path.forEach((move, i) => {
    const b = document.createElement('button');
    b.textContent = cellName(move);
    b.addEventListener('click', () => { path = path.slice(0, i + 1); load(); });
    els.crumbs.append(b);
  });

  renderGroups(state.groups);
  renderBoard(state);
}

function renderGroups(groups) {
  els.groups.innerHTML = '';
  if (!groups.length) {
    els.groups.textContent = 'No child groups from this position.';
    return;
  }
  for (const group of groups) {
    const row = document.createElement('div');
    row.className = 'group';
    row.innerHTML =
      '<strong>' + cellName(group.move) + '</strong>' +
      '<div><div class="bar"><div style="width:' + group.percent + '%;background:' + colorFor(group.percent) + '"></div></div>' +
      '<div class="moves">' + group.moves.map(cellName).join(', ') + '</div></div>' +
      '<div class="percent">' + group.percent.toFixed(1) + '%</div>';
    row.addEventListener('click', () => {
      path.push(group.move);
      load();
    });
    els.groups.append(row);
  }
}

function renderBoard(state) {
  const svg = els.board;
  svg.innerHTML = '';
  const width = 760;
  const height = 660;
  const spacing = 94;
  const ySpacing = 82;
  const radius = 31;
  const top = 52;
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

  for (const cell of state.cells) {
    const x = width / 2 + (cell.col - cell.row / 2) * spacing;
    const y = top + cell.row * ySpacing;
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', 'cell' + (cell.playable ? ' playable' : '') + (cell.active ? ' active' : ''));
    g.setAttribute('transform', 'translate(' + x + ',' + y + ')');
    if (cell.playable) {
      g.addEventListener('click', () => {
        path = cell.next_path.slice();
        load();
      });
      g.appendChild(title(cellName(cell.index) + ' ' + cell.percent.toFixed(1) + '% (' + fmtInt(cell.resolved) + '/' + fmtInt(cell.total) + ')'));
    }

    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('r', radius);
    circle.setAttribute('fill', fillForCell(cell));
    circle.setAttribute('stroke', cell.canonical ? '#1f2937' : '#9aa6b8');
    circle.setAttribute('stroke-width', cell.canonical ? '2' : '1.4');
    g.appendChild(circle);

    const main = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    main.setAttribute('class', 'main');
    main.setAttribute('y', cell.playable ? '-7' : '0');
    main.setAttribute('fill', textColorForCell(cell));
    main.textContent = cell.value ? signed(cell.value) : cellName(cell.index);
    g.appendChild(main);

    if (cell.playable) {
      const sub = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      sub.setAttribute('class', 'sub');
      sub.setAttribute('y', '13');
      sub.setAttribute('fill', textColorForCell(cell));
      sub.textContent = cell.percent.toFixed(0) + '%';
      g.appendChild(sub);
    }
    svg.appendChild(g);
  }
}

function title(text) {
  const t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
  t.textContent = text;
  return t;
}

function fillForCell(cell) {
  if (cell.value) return cell.value > 0 ? '#e0f2fe' : '#fee2e2';
  if (!cell.playable) return '#edf1f7';
  const pct = cell.percent || 0;
  if (pct >= 99.999) return '#c7f0d8';
  if (pct >= 50) return '#fde9b7';
  if (pct > 0) return '#ffd5cf';
  return '#ffffff';
}

function textColorForCell(cell) {
  if (cell.playable) return '#111827';
  if (cell.value) return '#111827';
  return '#667085';
}

function colorFor(pct) {
  if (pct >= 99.999) return '#16865a';
  if (pct >= 50) return '#b7791f';
  if (pct > 0) return '#c24135';
  return '#9aa6b8';
}

function pctOf(work) {
  return work.total > 0 ? Math.round((work.resolved / work.total * 100) * 10) / 10 : 0;
}

function fmtInt(n) {
  return new Intl.NumberFormat().format(n || 0);
}

function cellName(index) {
  return String.fromCharCode(65 + index);
}

function signed(n) {
  return n > 0 ? '+' + n : String(n);
}

load();
setInterval(load, 30000);
</script>
</body>
</html>`
