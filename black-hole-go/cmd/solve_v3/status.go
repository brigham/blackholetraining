package main

import (
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"sync"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type statusTracker struct {
	mu          sync.Mutex
	filename    string
	startedAt   time.Time
	hostname    string
	pid         int
	bookDepth   int
	ttFile      string
	ttShardsDir string

	phase       string
	lastError   string
	lastNodes   uint64
	lastSample  time.Time
	lastSync    syncStatus
	checkpoint  checkpointStatus
	book        bookStatus
	activeChild map[string]activeChild
}

type runStatus struct {
	SchemaVersion int              `json:"schema_version"`
	UpdatedAt     string           `json:"updated_at"`
	StartedAt     string           `json:"started_at"`
	ElapsedSec    float64          `json:"elapsed_sec"`
	Hostname      string           `json:"hostname"`
	PID           int              `json:"pid"`
	Phase         string           `json:"phase"`
	LastError     string           `json:"last_error,omitempty"`
	Board         boardStatus      `json:"board"`
	TT            ttStatus         `json:"tt"`
	Search        searchStatus     `json:"search"`
	Memory        memoryStatus     `json:"memory"`
	Book          bookStatusView   `json:"book"`
	Checkpoint    checkpointStatus `json:"checkpoint"`
	LastSync      syncStatus       `json:"last_sync"`
}

type boardStatus struct {
	Rows      int `json:"rows"`
	CellCount int `json:"cell_count"`
}

type ttStatus struct {
	File        string `json:"file"`
	ShardsDir   string `json:"shards_dir"`
	Size        int    `json:"size"`
	ShardCount  int    `json:"shard_count"`
	DirtyShards int    `json:"dirty_shards"`
}

type searchStatus struct {
	Nodes            uint64         `json:"nodes"`
	NodesPerSec      float64        `json:"nodes_per_sec"`
	IntervalNodesSec float64        `json:"interval_nodes_per_sec"`
	NodesAtDepth     map[int]uint64 `json:"nodes_at_depth"`
	DepthProfile     []depthCount   `json:"depth_profile"`
	TT               ttSearchStats  `json:"tt"`
}

type ttSearchStats struct {
	Probes     uint64  `json:"probes"`
	Hits       uint64  `json:"hits"`
	HitRate    float64 `json:"hit_rate"`
	Cutoffs    uint64  `json:"cutoffs"`
	CutoffRate float64 `json:"cutoff_rate"`
	Stores     uint64  `json:"stores"`
	// Per-ply hit and cutoff rates, keyed by ply, for plies with at least one
	// probe. Lets a watcher see where in the tree the table is paying off.
	HitRateByPly    map[int]float64 `json:"hit_rate_by_ply"`
	CutoffRateByPly map[int]float64 `json:"cutoff_rate_by_ply"`
}

type depthCount struct {
	Depth int    `json:"depth"`
	Nodes uint64 `json:"nodes"`
}

type memoryStatus struct {
	AllocBytes     uint64 `json:"alloc_bytes"`
	HeapAllocBytes uint64 `json:"heap_alloc_bytes"`
	HeapSysBytes   uint64 `json:"heap_sys_bytes"`
	SysBytes       uint64 `json:"sys_bytes"`
	NumGC          uint32 `json:"num_gc"`
	PauseTotalNs   uint64 `json:"pause_total_ns"`
	Goroutines     int    `json:"goroutines"`
}

type checkpointStatus struct {
	Label          string `json:"label,omitempty"`
	StartedAt      string `json:"started_at,omitempty"`
	FinishedAt     string `json:"finished_at,omitempty"`
	DurationMillis int64  `json:"duration_millis"`
	ShardsChecked  int    `json:"shards_checked"`
	ShardsSaved    int    `json:"shards_saved"`
	EntriesSaved   int    `json:"entries_saved"`
	Error          string `json:"error,omitempty"`
}

type syncStatus struct {
	Path           string `json:"path,omitempty"`
	Destination    string `json:"destination,omitempty"`
	StartedAt      string `json:"started_at,omitempty"`
	FinishedAt     string `json:"finished_at,omitempty"`
	DurationMillis int64  `json:"duration_millis,omitempty"`
	Error          string `json:"error,omitempty"`
}

type bookStatus struct {
	Filename              string
	ProgressFilename      string
	Depth                 int
	ExistingEntries       int
	ExistingProgress      int
	WrittenEntries        int
	WrittenProgress       int
	EntriesWrittenByPly   map[int]int
	ProgressWrittenByPly  map[int]int
	ChildrenFinishedByPly map[int]int
	ProgressReusedByPly   map[int]int
	CurrentHash           string
	CurrentPly            int
	CurrentLine           []int8
	CurrentMoveCount      int
	LastDurableProgressAt time.Time
	SlowestChild          completedChild
}

type bookStatusView struct {
	Filename              string              `json:"filename"`
	ProgressFilename      string              `json:"progress_filename"`
	Depth                 int                 `json:"depth"`
	ExistingEntries       int                 `json:"existing_entries"`
	ExistingProgress      int                 `json:"existing_progress"`
	WrittenEntries        int                 `json:"written_entries"`
	WrittenProgress       int                 `json:"written_progress"`
	EntriesWrittenByPly   map[int]int         `json:"entries_written_by_ply"`
	ProgressWrittenByPly  map[int]int         `json:"progress_written_by_ply"`
	ChildrenFinishedByPly map[int]int         `json:"children_finished_by_ply"`
	ProgressReusedByPly   map[int]int         `json:"progress_reused_by_ply"`
	CurrentHash           string              `json:"current_hash,omitempty"`
	CurrentPly            int                 `json:"current_ply"`
	CurrentLine           []int8              `json:"current_line,omitempty"`
	CurrentMoveCount      int                 `json:"current_move_count,omitempty"`
	LastDurableProgressAt string              `json:"last_durable_progress_at,omitempty"`
	ActiveChildCount      int                 `json:"active_child_count"`
	ActiveChildren        []activeChildView   `json:"active_children,omitempty"`
	SlowestChild          *completedChildView `json:"slowest_child,omitempty"`
}

type activeChild struct {
	Hash      string
	Ply       int
	Line      []int8
	Move      int8
	MoveCount int
	StartedAt time.Time
}

type activeChildView struct {
	Hash      string `json:"hash"`
	Ply       int    `json:"ply"`
	Line      []int8 `json:"line,omitempty"`
	Move      int8   `json:"move"`
	MoveCount int    `json:"move_count"`
	StartedAt string `json:"started_at"`
	AgeSec    int64  `json:"age_sec"`
}

type completedChild struct {
	Hash         string
	Ply          int
	Line         []int8
	Move         int8
	MoveCount    int
	Score        int
	FromProgress bool
	Duration     time.Duration
	FinishedAt   time.Time
}

type completedChildView struct {
	Hash           string `json:"hash"`
	Ply            int    `json:"ply"`
	Line           []int8 `json:"line,omitempty"`
	Move           int8   `json:"move"`
	MoveCount      int    `json:"move_count"`
	Score          int    `json:"score"`
	FromProgress   bool   `json:"from_progress"`
	DurationMillis int64  `json:"duration_millis"`
	FinishedAt     string `json:"finished_at"`
}

func newStatusTracker(filename string, startedAt time.Time, bookDepth int, ttFile, ttShardsDir string) *statusTracker {
	hostname, _ := os.Hostname()
	return &statusTracker{
		filename:    filename,
		startedAt:   startedAt,
		hostname:    hostname,
		pid:         os.Getpid(),
		bookDepth:   bookDepth,
		ttFile:      ttFile,
		ttShardsDir: ttShardsDir,
		phase:       "starting",
		lastSample:  startedAt,
		book: bookStatus{
			Depth:                 bookDepth,
			EntriesWrittenByPly:   make(map[int]int),
			ProgressWrittenByPly:  make(map[int]int),
			ChildrenFinishedByPly: make(map[int]int),
			ProgressReusedByPly:   make(map[int]int),
		},
		activeChild: make(map[string]activeChild),
	}
}

func (s *statusTracker) SetPhase(phase string) {
	s.mu.Lock()
	s.phase = phase
	s.mu.Unlock()
}

func (s *statusTracker) SetError(err error) {
	if err == nil {
		return
	}
	s.mu.Lock()
	s.lastError = err.Error()
	s.mu.Unlock()
}

func (s *statusTracker) RecordCheckpoint(result checkpointStatus) {
	s.mu.Lock()
	s.checkpoint = result
	if result.Error != "" {
		s.lastError = result.Error
	}
	s.mu.Unlock()
}

func (s *statusTracker) RecordSync(result syncStatus) {
	s.mu.Lock()
	s.lastSync = result
	if result.Error != "" {
		s.lastError = result.Error
	}
	s.mu.Unlock()
}

func (s *statusTracker) OpeningBookLoaded(stats blackhole.OpeningBookStats) {
	s.mu.Lock()
	s.book.Filename = stats.Filename
	s.book.ProgressFilename = stats.ProgressFilename
	s.book.ExistingEntries = stats.Existing
	s.book.ExistingProgress = stats.ExistingProgress
	s.mu.Unlock()
}

func (s *statusTracker) OpeningBookPositionStarted(event blackhole.BookSearchEvent) {
	s.mu.Lock()
	s.book.CurrentHash = event.Hash
	s.book.CurrentPly = int(event.Ply)
	s.book.CurrentLine = copyLine(event.Line)
	s.book.CurrentMoveCount = event.MoveCount
	s.mu.Unlock()
}

func (s *statusTracker) OpeningBookChildStarted(event blackhole.BookSearchEvent) {
	child := activeChild{
		Hash:      event.Hash,
		Ply:       int(event.Ply),
		Line:      copyLine(event.Line),
		Move:      event.Move,
		MoveCount: event.MoveCount,
		StartedAt: time.Now(),
	}
	s.mu.Lock()
	s.activeChild[childKey(event)] = child
	s.mu.Unlock()
}

func (s *statusTracker) OpeningBookChildFinished(event blackhole.BookSearchEvent) {
	now := time.Now()
	done := completedChild{
		Hash:         event.Hash,
		Ply:          int(event.Ply),
		Line:         copyLine(event.Line),
		Move:         event.Move,
		MoveCount:    event.MoveCount,
		Score:        event.Score,
		FromProgress: event.FromProgress,
		Duration:     event.Duration,
		FinishedAt:   now,
	}
	s.mu.Lock()
	delete(s.activeChild, childKey(event))
	s.book.ChildrenFinishedByPly[int(event.Ply)]++
	if event.FromProgress {
		s.book.ProgressReusedByPly[int(event.Ply)]++
	}
	if event.Duration > s.book.SlowestChild.Duration {
		s.book.SlowestChild = done
	}
	s.mu.Unlock()
}

func (s *statusTracker) OpeningBookProgressWritten(entry blackhole.BookProgressEntry, stats blackhole.OpeningBookStats) {
	s.mu.Lock()
	s.book.WrittenProgress = stats.ProgressWritten
	s.book.ExistingProgress = stats.ExistingProgress
	s.book.ProgressWrittenByPly[int(entry.Ply)]++
	s.book.LastDurableProgressAt = time.Now()
	s.mu.Unlock()
}

func (s *statusTracker) OpeningBookEntryWritten(entry blackhole.BookEntry, stats blackhole.OpeningBookStats) {
	s.mu.Lock()
	s.book.WrittenEntries = stats.Written
	s.book.ExistingEntries = stats.Existing
	s.book.EntriesWrittenByPly[int(entry.Ply)]++
	s.book.LastDurableProgressAt = time.Now()
	s.mu.Unlock()
}

func (s *statusTracker) Write() error {
	status := s.snapshot()
	tmp := s.filename + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	enc := json.NewEncoder(f)
	enc.SetIndent("", "  ")
	if err := enc.Encode(status); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, s.filename)
}

func (s *statusTracker) snapshot() runStatus {
	now := time.Now()
	nodes, nodesAtDepth := blackhole.GetStats()
	elapsed := now.Sub(s.startedAt).Seconds()
	lifetimeNPS := 0.0
	if elapsed > 0 {
		lifetimeNPS = float64(nodes) / elapsed
	}

	s.mu.Lock()
	intervalNPS := 0.0
	if delta := now.Sub(s.lastSample).Seconds(); delta > 0 {
		intervalNPS = float64(nodes-s.lastNodes) / delta
	}
	s.lastSample = now
	s.lastNodes = nodes
	phase := s.phase
	lastError := s.lastError
	checkpoint := s.checkpoint
	lastSync := s.lastSync
	book := s.bookStatusViewLocked(now)
	s.mu.Unlock()

	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	tt := blackhole.GetTTShardStats()
	ttSearch := blackhole.GetTTStats()
	ttByPly := blackhole.GetTTStatsByDepth()
	hitRateByPly := make(map[int]float64, len(ttByPly))
	cutoffRateByPly := make(map[int]float64, len(ttByPly))
	for _, d := range ttByPly {
		hitRateByPly[d.Depth] = d.HitRate()
		cutoffRateByPly[d.Depth] = d.CutoffRate()
	}
	depthMap := make(map[int]uint64)
	depthProfile := make([]depthCount, 0, len(nodesAtDepth))
	for depth, count := range nodesAtDepth {
		if count == 0 {
			continue
		}
		depthMap[depth] = count
		depthProfile = append(depthProfile, depthCount{Depth: depth, Nodes: count})
	}

	return runStatus{
		SchemaVersion: 1,
		UpdatedAt:     formatTime(now),
		StartedAt:     formatTime(s.startedAt),
		ElapsedSec:    elapsed,
		Hostname:      s.hostname,
		PID:           s.pid,
		Phase:         phase,
		LastError:     lastError,
		Board: boardStatus{
			Rows:      blackhole.BoardRows,
			CellCount: blackhole.CellCount,
		},
		TT: ttStatus{
			File:        s.ttFile,
			ShardsDir:   s.ttShardsDir,
			Size:        blackhole.TTSize,
			ShardCount:  tt.ShardCount,
			DirtyShards: tt.DirtyShards,
		},
		Search: searchStatus{
			Nodes:            nodes,
			NodesPerSec:      lifetimeNPS,
			IntervalNodesSec: intervalNPS,
			NodesAtDepth:     depthMap,
			DepthProfile:     depthProfile,
			TT: ttSearchStats{
				Probes:          ttSearch.Probes,
				Hits:            ttSearch.Hits,
				HitRate:         ttSearch.HitRate(),
				Cutoffs:         ttSearch.Cutoffs,
				CutoffRate:      ttSearch.CutoffRate(),
				Stores:          ttSearch.Stores,
				HitRateByPly:    hitRateByPly,
				CutoffRateByPly: cutoffRateByPly,
			},
		},
		Memory: memoryStatus{
			AllocBytes:     mem.Alloc,
			HeapAllocBytes: mem.HeapAlloc,
			HeapSysBytes:   mem.HeapSys,
			SysBytes:       mem.Sys,
			NumGC:          mem.NumGC,
			PauseTotalNs:   mem.PauseTotalNs,
			Goroutines:     runtime.NumGoroutine(),
		},
		Book:       book,
		Checkpoint: checkpoint,
		LastSync:   lastSync,
	}
}

func (s *statusTracker) bookStatusViewLocked(now time.Time) bookStatusView {
	active := make([]activeChildView, 0, len(s.activeChild))
	for _, child := range s.activeChild {
		active = append(active, activeChildView{
			Hash:      child.Hash,
			Ply:       child.Ply,
			Line:      copyLine(child.Line),
			Move:      child.Move,
			MoveCount: child.MoveCount,
			StartedAt: formatTime(child.StartedAt),
			AgeSec:    int64(now.Sub(child.StartedAt).Seconds()),
		})
	}

	var slowest *completedChildView
	if !s.book.SlowestChild.FinishedAt.IsZero() {
		slowest = &completedChildView{
			Hash:           s.book.SlowestChild.Hash,
			Ply:            s.book.SlowestChild.Ply,
			Line:           copyLine(s.book.SlowestChild.Line),
			Move:           s.book.SlowestChild.Move,
			MoveCount:      s.book.SlowestChild.MoveCount,
			Score:          s.book.SlowestChild.Score,
			FromProgress:   s.book.SlowestChild.FromProgress,
			DurationMillis: s.book.SlowestChild.Duration.Milliseconds(),
			FinishedAt:     formatTime(s.book.SlowestChild.FinishedAt),
		}
	}

	return bookStatusView{
		Filename:              s.book.Filename,
		ProgressFilename:      s.book.ProgressFilename,
		Depth:                 s.book.Depth,
		ExistingEntries:       s.book.ExistingEntries,
		ExistingProgress:      s.book.ExistingProgress,
		WrittenEntries:        s.book.WrittenEntries,
		WrittenProgress:       s.book.WrittenProgress,
		EntriesWrittenByPly:   cloneIntMap(s.book.EntriesWrittenByPly),
		ProgressWrittenByPly:  cloneIntMap(s.book.ProgressWrittenByPly),
		ChildrenFinishedByPly: cloneIntMap(s.book.ChildrenFinishedByPly),
		ProgressReusedByPly:   cloneIntMap(s.book.ProgressReusedByPly),
		CurrentHash:           s.book.CurrentHash,
		CurrentPly:            s.book.CurrentPly,
		CurrentLine:           copyLine(s.book.CurrentLine),
		CurrentMoveCount:      s.book.CurrentMoveCount,
		LastDurableProgressAt: formatOptionalTime(s.book.LastDurableProgressAt),
		ActiveChildCount:      len(active),
		ActiveChildren:        active,
		SlowestChild:          slowest,
	}
}

func childKey(event blackhole.BookSearchEvent) string {
	return fmt.Sprintf("%s/%d/%v/%d", event.Hash, event.Ply, event.Line, event.Move)
}

func copyLine(line []int8) []int8 {
	if len(line) == 0 {
		return nil
	}
	out := make([]int8, len(line))
	copy(out, line)
	return out
}

func cloneIntMap(in map[int]int) map[int]int {
	out := make(map[int]int, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func formatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
}

func formatOptionalTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return formatTime(t)
}
