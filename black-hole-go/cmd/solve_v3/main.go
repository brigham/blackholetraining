package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	ttFile := flag.String("tt", "tt_v3.bin", "transposition table checkpoint path")
	ttShardsDir := flag.String("tt-shards", "tt_v3_shards", "sharded transposition table checkpoint directory; empty uses -tt flat file")
	bookFile := flag.String("book", "book_v3.jsonl", "opening book JSONL path")
	bookDepth := flag.Int("book-depth", 4, "opening book depth in plies; use -1 to disable")
	checkpointInterval := flag.Duration("checkpoint-interval", 5*time.Minute, "checkpoint interval")
	flag.Parse()

	b := blackhole.NewMutableBoard()
	gcsBucket := os.Getenv("GCS_BUCKET")

	fmt.Printf("Solving Black Hole (V3: %d-row/%d-cell board, %d-entry TT) with Persistence...\n", blackhole.BoardRows, blackhole.CellCount, blackhole.TTSize)

	// Load existing TT V3
	fmt.Println("Loading Transposition Table V3...")
	startLoad := time.Now()
	err := loadTT(*ttFile, *ttShardsDir)
	if err != nil {
		fmt.Printf("Error loading TT: %v\n", err)
	} else {
		fmt.Printf("TT Loaded in %s\n", time.Since(startLoad))
	}

	// Setup signal handler for graceful save on Ctrl+C or kill
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigs
		fmt.Println("\nReceived interrupt, checkpointing TT V3...")
		checkpointTT("Interrupt", *ttFile, *ttShardsDir, gcsBucket)
		os.Exit(0)
	}()

	// Setup periodic Progress Report
	startTime := time.Now()
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		for range ticker.C {
			nodes, nodesAtDepth := blackhole.GetStats()
			elapsed := time.Since(startTime)
			nps := float64(nodes) / elapsed.Seconds() / 1000000.0

			fmt.Printf("\n--- Progress Report V3 (%s elapsed) ---\n", elapsed.Round(time.Second))
			fmt.Printf("Total Nodes: %d (%.2fM n/s)\n", nodes, nps)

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

	// Setup separate periodic Save.
	go func() {
		ticker := time.NewTicker(*checkpointInterval)
		for range ticker.C {
			checkpointTT("Checkpoint", *ttFile, *ttShardsDir, gcsBucket)
			if gcsBucket != "" && *bookDepth >= 0 {
				syncToGCS(gcsBucket, *bookFile)
				syncToGCS(gcsBucket, *bookFile+".progress.jsonl")
			}
		}
	}()

	blackhole.ResetStats()
	var move int8
	var score int
	if *bookDepth >= 0 {
		fmt.Printf("Building exact opening book to ply %d at %s...\n", *bookDepth, *bookFile)
		rootEntry, stats, err := blackhole.BuildOpeningBook(b, *bookDepth, *bookFile, false)
		if err != nil {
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
		move, score = blackhole.ParallelSolve(b, false)
	}

	elapsed := time.Since(startTime)

	// Final Save
	fmt.Println("Final Save of TT V3...")
	checkpointTT("Final", *ttFile, *ttShardsDir, gcsBucket)
	if gcsBucket != "" {
		if *bookDepth >= 0 {
			syncToGCS(gcsBucket, *bookFile)
			syncToGCS(gcsBucket, *bookFile+".progress.jsonl")
		}
	}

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

func checkpointTT(label, ttFile, ttShardsDir, bucket string) {
	fmt.Printf("\n%s: Saving TT V3...\n", label)
	startSave := time.Now()
	if ttShardsDir != "" {
		stats, err := blackhole.SaveDirtyTTShards(ttShardsDir)
		if err != nil {
			fmt.Printf("%s TT shard save error: %v\n", label, err)
			return
		}
		fmt.Printf("%s Done (Save took %s, saved %d/%d shards, %d entries)\n", label, time.Since(startSave), stats.ShardsSaved, stats.ShardsChecked, stats.EntriesSaved)
		if bucket != "" {
			syncToGCS(bucket, ttShardsDir)
		}
		return
	}

	if err := blackhole.SaveTT(ttFile); err != nil {
		fmt.Printf("%s TT save error: %v\n", label, err)
		return
	}
	fmt.Printf("%s Done (Save took %s)\n", label, time.Since(startSave))
	if bucket != "" {
		syncToGCS(bucket, ttFile)
	}
}

func syncToGCS(bucket, filename string) {
	if _, err := os.Stat(filename); err != nil {
		fmt.Printf("Skipping GCS sync for %s: %v\n", filename, err)
		return
	}

	dest := fmt.Sprintf("gs://%s/%s", bucket, filename)
	fmt.Printf("Syncing %s to %s...\n", filename, dest)
	info, err := os.Stat(filename)
	if err != nil {
		fmt.Printf("Skipping GCS sync for %s: %v\n", filename, err)
		return
	}
	var cmd *exec.Cmd
	if info.IsDir() {
		cmd = exec.Command("gsutil", "-m", "rsync", "-r", filename, dest)
	} else {
		cmd = exec.Command("gsutil", "cp", filename, dest)
	}
	output, err := cmd.CombinedOutput()
	if err != nil {
		fmt.Printf("GCS Sync Error for %s: %v\n", filename, err)
		if len(output) > 0 {
			fmt.Printf("GCS Sync Output:\n%s\n", output)
		}
		return
	}
	if len(output) > 0 {
		fmt.Printf("GCS Sync Output:\n%s\n", output)
	}
	fmt.Printf("GCS Sync Done for %s.\n", filename)
}
