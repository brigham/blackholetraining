package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	ttFile := flag.String("tt", "tt_v3.bin", "transposition table checkpoint path")
	bookFile := flag.String("book", "book_v3.jsonl", "opening book JSONL path")
	bookDepth := flag.Int("book-depth", 4, "opening book depth in plies; use -1 to disable")
	flag.Parse()

	b := blackhole.NewMutableBoard()

	fmt.Println("Solving Black Hole (V3: 4GB TT + Depth Replacement) with Persistence...")

	// Load existing TT V3
	fmt.Println("Loading Transposition Table V3...")
	startLoad := time.Now()
	err := blackhole.LoadTT(*ttFile)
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
		fmt.Println("\nReceived interrupt, saving TT V3...")
		blackhole.SaveTT(*ttFile)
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
			for i := 21; i >= 0; i-- {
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

	// Setup separate periodic Save (every 5 minutes)
	gcsBucket := os.Getenv("GCS_BUCKET")
	go func() {
		ticker := time.NewTicker(5 * time.Minute)
		for range ticker.C {
			fmt.Println("\nCheckpoint: Saving TT V3...")
			startSave := time.Now()
			blackhole.SaveTT(*ttFile)
			fmt.Printf("Checkpoint Done (Save took %s)\n", time.Since(startSave))

			if gcsBucket != "" {
				fmt.Printf("Syncing to gs://%s/%s...\n", gcsBucket, *ttFile)
				cmd := exec.Command("gsutil", "cp", *ttFile, fmt.Sprintf("gs://%s/%s", gcsBucket, *ttFile))
				if err := cmd.Run(); err != nil {
					fmt.Printf("GCS Sync Error: %v\n", err)
				} else {
					fmt.Println("GCS Sync Done.")
				}
				if *bookDepth >= 0 {
					exec.Command("gsutil", "cp", *bookFile, fmt.Sprintf("gs://%s/%s", gcsBucket, *bookFile)).Run()
				}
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
		fmt.Printf("Opening book complete: %d existing entries, %d new entries written\n", stats.Existing, stats.Written)
	} else {
		move, score = blackhole.ParallelSolve(b, false)
	}

	elapsed := time.Since(startTime)

	// Final Save
	fmt.Println("Final Save of TT V3...")
	blackhole.SaveTT(*ttFile)
	if gcsBucket != "" {
		fmt.Printf("Final Sync to gs://%s/%s...\n", gcsBucket, *ttFile)
		exec.Command("gsutil", "cp", *ttFile, fmt.Sprintf("gs://%s/%s", gcsBucket, *ttFile)).Run()
		if *bookDepth >= 0 {
			exec.Command("gsutil", "cp", *bookFile, fmt.Sprintf("gs://%s/%s", gcsBucket, *bookFile)).Run()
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
