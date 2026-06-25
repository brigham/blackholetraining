package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	ttFile := flag.String("tt", "tt_v3.bin", "transposition table checkpoint path")
	ttShardsDir := flag.String("tt-shards", "tt_v3_shards", "sharded transposition table checkpoint directory; empty uses -tt flat file")
	bookFile := flag.String("book", "book_v3.jsonl", "opening book JSONL path")
	bookDepth := flag.Int("book-depth", 4, "opening book depth in plies; use -1 to disable")
	bookParallelPly := flag.Int("book-parallel-ply", 4, "opening book ply to pre-solve in parallel; 0 disables frontier pre-solve")
	bookWorkers := flag.Int("book-workers", 0, "opening book worker count; 0 uses runtime.NumCPU")
	checkpointInterval := flag.Duration("checkpoint-interval", 5*time.Minute, "checkpoint interval")
	statusFile := flag.String("status", "status_v3.json", "run status JSON path; empty disables status output")
	statusInterval := flag.Duration("status-interval", 30*time.Second, "status write/sync interval")
	flag.Parse()

	startTime := time.Now()
	b := blackhole.NewMutableBoard()
	gcsBucket := os.Getenv("GCS_BUCKET")
	status := newStatusTracker(*statusFile, startTime, *bookDepth, *ttFile, *ttShardsDir)
	defer writeStatus(status, gcsBucket)

	fmt.Printf("Solving Black Hole (V3: %d-row/%d-cell board, %d-entry TT) with Persistence...\n", blackhole.BoardRows, blackhole.CellCount, blackhole.TTSize)

	// Load existing TT V3
	status.SetPhase("loading_tt")
	fmt.Println("Loading Transposition Table V3...")
	startLoad := time.Now()
	err := loadTT(*ttFile, *ttShardsDir)
	if err != nil {
		status.SetError(err)
		fmt.Printf("Error loading TT: %v\n", err)
	} else {
		fmt.Printf("TT Loaded in %s\n", time.Since(startLoad))
	}
	status.SetPhase("initializing")

	// Setup signal handler for graceful save on Ctrl+C or kill
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigs
		fmt.Println("\nReceived interrupt, checkpointing TT V3...")
		status.SetPhase("interrupted_checkpointing")
		result := checkpointTT("Interrupt", *ttFile, *ttShardsDir, gcsBucket, status)
		status.RecordCheckpoint(result)
		if gcsBucket != "" && *bookDepth >= 0 {
			status.RecordSync(syncToGCS(gcsBucket, *bookFile))
			status.RecordSync(syncToGCS(gcsBucket, *bookFile+".progress.jsonl"))
		}
		writeStatus(status, gcsBucket)
		os.Exit(0)
	}()

	// Setup periodic Progress Report
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		for range ticker.C {
			nodes, nodesAtDepth := blackhole.GetStats()
			elapsed := time.Since(startTime)
			nps := float64(nodes) / elapsed.Seconds() / 1000000.0

			fmt.Printf("\n--- Progress Report V3 (%s elapsed) ---\n", elapsed.Round(time.Second))
			fmt.Printf("Total Nodes: %d (%.2fM n/s)\n", nodes, nps)

			tt := blackhole.GetTTStats()
			fmt.Printf("TT: %d probes, %d hits (%.1f%%), %d cutoffs (%.1f%%), %d stores\n",
				tt.Probes, tt.Hits, tt.HitRate()*100, tt.Cutoffs, tt.CutoffRate()*100, tt.Stores)

			deepest := 0
			for i := len(nodesAtDepth) - 1; i >= 0; i-- {
				if nodesAtDepth[i] > 0 {
					deepest = i
					break
				}
			}

			fmt.Print("Depth Profile: ")
			for i := 0; i <= deepest; i++ {
				if nodesAtDepth[i] > 0 {
					fmt.Printf("[%d:%d] ", i, nodesAtDepth[i])
				}
			}
			fmt.Println()
		}
	}()

	if *statusFile != "" {
		go func() {
			ticker := time.NewTicker(*statusInterval)
			for range ticker.C {
				writeStatus(status, gcsBucket)
			}
		}()
	}

	// Setup separate periodic Save.
	go func() {
		ticker := time.NewTicker(*checkpointInterval)
		for range ticker.C {
			status.SetPhase("checkpointing")
			result := checkpointTT("Checkpoint", *ttFile, *ttShardsDir, gcsBucket, status)
			status.RecordCheckpoint(result)
			if gcsBucket != "" && *bookDepth >= 0 {
				status.RecordSync(syncToGCS(gcsBucket, *bookFile))
				status.RecordSync(syncToGCS(gcsBucket, *bookFile+".progress.jsonl"))
			}
			status.SetPhase("solving")
			writeStatus(status, gcsBucket)
		}
	}()

	blackhole.ResetStats()
	var move int8
	var score int
	if *bookDepth >= 0 {
		status.SetPhase("building_opening_book")
		fmt.Printf("Building exact opening book to ply %d at %s (parallel ply %d, workers %d)...\n", *bookDepth, *bookFile, *bookParallelPly, *bookWorkers)
		rootEntry, stats, err := blackhole.BuildOpeningBookWithOptions(b, *bookDepth, *bookFile, false, blackhole.OpeningBookOptions{
			Observer:    status,
			ParallelPly: *bookParallelPly,
			Workers:     *bookWorkers,
		})
		if err != nil {
			status.SetError(err)
			status.SetPhase("error")
			writeStatus(status, gcsBucket)
			fmt.Printf("Opening book error: %v\n", err)
			os.Exit(1)
		}
		move = rootEntry.BestMove
		score = rootEntry.Score
		fmt.Printf(
			"Opening book complete: %d existing entries, %d existing progress records, %d new entries written, %d new progress records written\n",
			stats.Existing,
			stats.ExistingProgress,
			stats.Written,
			stats.ProgressWritten,
		)
	} else {
		status.SetPhase("solving")
		move, score = blackhole.ParallelSolve(b, false)
	}

	elapsed := time.Since(startTime)

	// Final Save
	status.SetPhase("final_checkpointing")
	fmt.Println("Final Save of TT V3...")
	result := checkpointTT("Final", *ttFile, *ttShardsDir, gcsBucket, status)
	status.RecordCheckpoint(result)
	if gcsBucket != "" {
		if *bookDepth >= 0 {
			status.RecordSync(syncToGCS(gcsBucket, *bookFile))
			status.RecordSync(syncToGCS(gcsBucket, *bookFile+".progress.jsonl"))
		}
	}
	status.SetPhase("complete")
	writeStatus(status, gcsBucket)

	fmt.Printf("\n--- Final Results (V3) ---\n")
	fmt.Printf("Perfect Play Score: %d\n", score)
	fmt.Printf("Best Initial Move: %d\n", move)
	fmt.Printf("Time: %s\n", elapsed)
	fmt.Printf("Nodes: %d\n", blackhole.Nodes)

	if score == 0 {
		fmt.Println("Conclusion: Perfect play leads to a DRAW.")
	} else if score > 0 {
		fmt.Printf("Conclusion: The FIRST player has a forced WIN by %d points.\n", score)
	} else {
		fmt.Printf("Conclusion: The SECOND player has a forced WIN by %d points.\n", -score)
	}
}

func loadTT(ttFile, ttShardsDir string) error {
	if ttShardsDir != "" {
		if ttShardsExist(ttShardsDir) {
			return blackhole.LoadTTShards(ttShardsDir)
		}
		fmt.Printf("No TT shards found in %s; falling back to flat TT %s\n", ttShardsDir, ttFile)
	}
	return blackhole.LoadTT(ttFile)
}

func ttShardsExist(dir string) bool {
	matches, err := filepath.Glob(filepath.Join(dir, "shard_*.bin"))
	return err == nil && len(matches) > 0
}

func checkpointTT(label, ttFile, ttShardsDir, bucket string, status *statusTracker) checkpointStatus {
	fmt.Printf("\n%s: Saving TT V3...\n", label)
	startSave := time.Now()
	result := checkpointStatus{
		Label:     label,
		StartedAt: formatTime(startSave),
	}
	if ttShardsDir != "" {
		stats, err := blackhole.SaveDirtyTTShards(ttShardsDir)
		result.FinishedAt = formatTime(time.Now())
		result.DurationMillis = time.Since(startSave).Milliseconds()
		result.ShardsChecked = stats.ShardsChecked
		result.ShardsSaved = stats.ShardsSaved
		result.EntriesSaved = stats.EntriesSaved
		if err != nil {
			result.Error = err.Error()
			fmt.Printf("%s TT shard save error: %v\n", label, err)
			return result
		}
		fmt.Printf("%s Done (Save took %s, saved %d/%d shards, %d entries)\n", label, time.Since(startSave), stats.ShardsSaved, stats.ShardsChecked, stats.EntriesSaved)
		if bucket != "" {
			status.RecordSync(syncToGCS(bucket, ttShardsDir))
		}
		return result
	}

	if err := blackhole.SaveTT(ttFile); err != nil {
		result.FinishedAt = formatTime(time.Now())
		result.DurationMillis = time.Since(startSave).Milliseconds()
		result.Error = err.Error()
		fmt.Printf("%s TT save error: %v\n", label, err)
		return result
	}
	result.FinishedAt = formatTime(time.Now())
	result.DurationMillis = time.Since(startSave).Milliseconds()
	fmt.Printf("%s Done (Save took %s)\n", label, time.Since(startSave))
	if bucket != "" {
		status.RecordSync(syncToGCS(bucket, ttFile))
	}
	return result
}

func syncToGCS(bucket, filename string) syncStatus {
	started := time.Now()
	result := syncStatus{
		Path:      filename,
		StartedAt: formatTime(started),
	}
	if _, err := os.Stat(filename); err != nil {
		result.FinishedAt = formatTime(time.Now())
		result.DurationMillis = time.Since(started).Milliseconds()
		result.Error = err.Error()
		fmt.Printf("Skipping GCS sync for %s: %v\n", filename, err)
		return result
	}

	dest := fmt.Sprintf("gs://%s/%s", bucket, filename)
	result.Destination = dest
	fmt.Printf("Syncing %s to %s...\n", filename, dest)
	info, err := os.Stat(filename)
	if err != nil {
		result.FinishedAt = formatTime(time.Now())
		result.DurationMillis = time.Since(started).Milliseconds()
		result.Error = err.Error()
		fmt.Printf("Skipping GCS sync for %s: %v\n", filename, err)
		return result
	}
	var cmd *exec.Cmd
	if info.IsDir() {
		cmd = exec.Command("gsutil", "-m", "rsync", "-r", filename, dest)
	} else {
		if err := validateSyncPayload(filename); err != nil {
			result.FinishedAt = formatTime(time.Now())
			result.DurationMillis = time.Since(started).Milliseconds()
			result.Error = err.Error()
			fmt.Printf("Skipping GCS sync for %s: %v\n", filename, err)
			return result
		}
		cmd = exec.Command("gsutil", "cp", filename, dest)
	}
	output, err := cmd.CombinedOutput()
	result.FinishedAt = formatTime(time.Now())
	result.DurationMillis = time.Since(started).Milliseconds()
	if err != nil {
		result.Error = err.Error()
		fmt.Printf("GCS Sync Error for %s: %v\n", filename, err)
		if len(output) > 0 {
			fmt.Printf("GCS Sync Output:\n%s\n", output)
		}
		return result
	}
	if len(output) > 0 {
		fmt.Printf("GCS Sync Output:\n%s\n", output)
	}
	fmt.Printf("GCS Sync Done for %s.\n", filename)
	return result
}

func validateSyncPayload(filename string) error {
	switch {
	case strings.HasSuffix(filename, ".jsonl"):
		return validateJSONLFile(filename)
	case strings.HasSuffix(filename, ".json"):
		data, err := os.ReadFile(filename)
		if err != nil {
			return err
		}
		if !json.Valid(data) {
			return fmt.Errorf("refusing to sync invalid JSON")
		}
	}
	return nil
}

func validateJSONLFile(filename string) error {
	f, err := os.Open(filename)
	if err != nil {
		return err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 1024), 1<<20)
	line := 0
	for scanner.Scan() {
		line++
		if !json.Valid(scanner.Bytes()) {
			return fmt.Errorf("refusing to sync invalid JSONL at line %d", line)
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return nil
}

func writeStatus(status *statusTracker, bucket string) {
	if status == nil || status.filename == "" {
		return
	}
	if err := status.Write(); err != nil {
		status.SetError(err)
		fmt.Printf("Status write error: %v\n", err)
		return
	}
	if bucket != "" {
		status.RecordSync(syncToGCS(bucket, status.filename))
	}
}
