package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	b := blackhole.NewMutableBoard()

	fmt.Println("Solving Black Hole (V2: Anonymous Safe Hashing) with Persistence...")

	// Load existing TT V2
	fmt.Println("Loading Transposition Table V2...")
	startLoad := time.Now()
	err := blackhole.LoadTT("tt_v2.bin")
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
		fmt.Println("\nReceived interrupt, saving TT V2...")
		blackhole.SaveTT("tt_v2.bin")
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

			fmt.Printf("\n--- Progress Report V2 (%s elapsed) ---\n", elapsed.Round(time.Second))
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

	// Setup separate periodic Save (every 5 minutes)
	go func() {
		ticker := time.NewTicker(5 * time.Minute)
		for range ticker.C {
			fmt.Println("\nCheckpoint: Saving TT V2...")
			startSave := time.Now()
			blackhole.SaveTT("tt_v2.bin")
			fmt.Printf("Checkpoint Done (Save took %s)\n", time.Since(startSave))
		}
	}()

	blackhole.ResetStats()
	move, score := blackhole.ParallelSolve(b, false)

	elapsed := time.Since(startTime)

	// Final Save
	fmt.Println("Final Save of TT V2...")
	blackhole.SaveTT("tt_v2.bin")

	fmt.Printf("\n--- Final Results (V2) ---\n")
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
