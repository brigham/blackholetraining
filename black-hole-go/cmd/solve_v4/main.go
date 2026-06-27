package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type TaskResult struct {
	TaskIndex      int                   `json:"task_index"`
	Nodes          uint64                `json:"nodes"`
	TTProbes       uint64                `json:"tt_probes"`
	TTHits         uint64                `json:"tt_hits"`
	TTCutoffs      uint64                `json:"tt_cutoffs"`
	ElapsedSeconds float64               `json:"elapsed_seconds"`
	Entries        []blackhole.BookEntry `json:"entries"`
}

func main() {
	mode := flag.String("mode", "count", "execution mode: count, worker, compile, status")
	taskIndexFlag := flag.Int("task-index", -1, "task index (default reads BATCH_TASK_INDEX env var)")
	totalTasks := flag.Int("total-tasks", 2000, "total number of partition tasks")
	bucket := flag.String("bucket", "", "GCS bucket name for syncs")
	localOutput := flag.String("local-output", "", "directory for local outputs (instead of GCS)")
	outputFile := flag.String("output", "book_v4.jsonl", "output file name for compile mode")
	workers := flag.Int("workers", 0, "number of worker threads; 0 defaults to CPU count")
	winLoss := flag.Bool("win-loss", false, "solve for Win/Loss/Draw instead of exact score margin")
	flag.Parse()

	// Default to reading from GCB environment variable if flag is unset
	taskIdx := *taskIndexFlag
	if taskIdx == -1 {
		if val := os.Getenv("BATCH_TASK_INDEX"); val != "" {
			if parsed, err := strconv.Atoi(val); err == nil {
				taskIdx = parsed
			}
		}
	}

	switch *mode {
	case "count":
		runCount()
	case "worker":
		runWorker(taskIdx, *totalTasks, *bucket, *localOutput, *workers, *winLoss)
	case "compile":
		runCompile(*bucket, *outputFile, *winLoss)
	case "status":
		runStatus(*bucket, *totalTasks)
	default:
		fmt.Printf("Unknown mode: %s\n", *mode)
		os.Exit(1)
	}
}

// 1. GENERATE ALL DETERMINISTIC PLY 5 CANONICAL STATES
func generateAllStates() [][]int8 {
	board := blackhole.NewMutableBoard()
	seen := make(map[uint64]struct{})
	var result [][]int8
	var dfs func(line []int8)

	dfs = func(line []int8) {
		if int(board.Filled()) == 5 {
			h := board.CanonicalHash()
			if _, ok := seen[h]; !ok {
				seen[h] = struct{}{}
				tmp := make([]int8, len(line))
				copy(tmp, line)
				result = append(result, tmp)
			}
			return
		}
		cells := board.Cells()
		for i := int8(0); i < int8(blackhole.CellCount); i++ {
			if cells[i] == 0 {
				board.Play(i)
				dfs(append(line, i))
				board.Undo()
			}
		}
	}
	dfs(nil)

	// Stable sort by CanonicalHash to guarantee identical ordering across all machines
	type sortedState struct {
		h    uint64
		line []int8
	}
	sorted := make([]sortedState, len(result))
	for i, line := range result {
		b := blackhole.NewMutableBoard()
		for _, m := range line {
			b.Play(m)
		}
		sorted[i] = sortedState{h: b.CanonicalHash(), line: line}
	}
	sort.Slice(sorted, func(i, j int) bool {
		return sorted[i].h < sorted[j].h
	})

	for i, s := range sorted {
		result[i] = s.line
	}
	return result
}

func runCount() {
	start := time.Now()
	fmt.Println("Generating all canonical ply 5 states...")
	states := generateAllStates()
	fmt.Printf("Generated %d states in %s\n", len(states), time.Since(start))
}

// 2. RUN WORKER TASK SLICE
func runWorker(taskIdx, totalTasks int, bucket, localDir string, numWorkers int, winLoss bool) {
	if taskIdx < 0 || taskIdx >= totalTasks {
		fmt.Printf("Invalid task index %d (total tasks: %d)\n", taskIdx, totalTasks)
		os.Exit(1)
	}

	// Check if results file already exists in GCS (for auto-resume)
	if bucket != "" {
		remotePath := fmt.Sprintf("results/task_%d.json", taskIdx)
		if gcsFileExists(bucket, remotePath) {
			fmt.Printf("Task %d: Result file already exists in GCS. Skipping.\n", taskIdx)
			return
		}
	}

	start := time.Now()
	allStates := generateAllStates()
	totalStates := len(allStates)

	// Partition indices
	chunkSize := (totalStates + totalTasks - 1) / totalTasks
	startIdx := taskIdx * chunkSize
	endIdx := startIdx + chunkSize
	if endIdx > totalStates {
		endIdx = totalStates
	}

	if startIdx >= totalStates {
		fmt.Printf("Task index %d has no states to process. Exiting.\n", taskIdx)
		return
	}

	taskStates := allStates[startIdx:endIdx]
	numPositions := len(taskStates)
	fmt.Printf("Task %d: Processing %d states (indices %d to %d)\n", taskIdx, numPositions, startIdx, endIdx-1)

	if numWorkers <= 0 {
		numWorkers = runtime.NumCPU()
	}
	fmt.Printf("Task %d: Using %d threads\n", taskIdx, numWorkers)

	// Setup job channel
	type job struct {
		index int
		line  []int8
	}
	jobs := make(chan job, numPositions)
	for i, line := range taskStates {
		jobs <- job{index: i, line: line}
	}
	close(jobs)

	// Track progress & metrics
	var (
		mu           sync.Mutex
		completed    int
		totalNodes   uint64
		bookEntries  = make([]blackhole.BookEntry, numPositions)
		lastReport   = time.Now()
		reportPeriod = 15 * time.Second
	)

	var wg sync.WaitGroup
	blackhole.ResetStats()

	for w := 0; w < numWorkers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			workerBoard := blackhole.NewMutableBoard()
			for j := range jobs {
				// Reconstruct board state at ply 5
				*workerBoard = *blackhole.NewMutableBoard()
				for _, move := range j.line {
					workerBoard.Play(move)
				}

				// Solve its 16 child moves (depth 15) using package EvaluateMoves
				scores := blackhole.EvaluateMoves(workerBoard, winLoss)

				// Calculate minimax backup values
				var bestMove int8 = -1
				var bestScore int
				maximizing := workerBoard.NextMove() > 0
				if maximizing {
					bestScore = -1000
				} else {
					bestScore = 1000
				}

				moveScores := make([]blackhole.BookMoveScore, len(scores))
				for idx, ms := range scores {
					moveScores[idx] = blackhole.BookMoveScore{
						Move:  ms.Move,
						Score: ms.Score,
					}
					if maximizing {
						if ms.Score > bestScore {
							bestScore = ms.Score
							bestMove = ms.Move
						}
					} else {
						if ms.Score < bestScore {
							bestScore = ms.Score
							bestMove = ms.Move
						}
					}
				}

				entry := blackhole.BookEntry{
					Version:    1,
					Hash:       fmt.Sprintf("%016x", workerBoard.CanonicalHash()),
					Ply:        workerBoard.Filled(),
					NextMove:   workerBoard.NextMove(),
					Score:      bestScore,
					BestMove:   bestMove,
					Moves:      moveScores,
					Line:       append([]int8(nil), j.line...),
					Cells:      workerBoard.Cells(),
					UseWinLoss: winLoss,
				}

				// Thread-safe update
				mu.Lock()
				bookEntries[j.index] = entry
				completed++
				nodes, _ := blackhole.GetStats()
				totalNodes = nodes

				if time.Since(lastReport) >= reportPeriod {
					tt := blackhole.GetTTStats()
					msg := fmt.Sprintf("Task %d: Completed %d/%d positions (%.1f%%). Nodes: %d (%.2fM n/s). TT Hit Rate: %.1f%%",
						taskIdx, completed, numPositions, float64(completed)*100/float64(numPositions),
						totalNodes, float64(totalNodes)/time.Since(start).Seconds()/1000000.0, tt.HitRate()*100)
					logJSON(map[string]interface{}{
						"severity":    "INFO",
						"message":     msg,
						"task_index":  taskIdx,
						"completed":   completed,
						"total":       numPositions,
						"percent":     float64(completed) * 100 / float64(numPositions),
						"nodes":       totalNodes,
						"nps":         float64(totalNodes) / time.Since(start).Seconds(),
						"tt_hit_rate": tt.HitRate(),
					})
					lastReport = time.Now()
				}
				mu.Unlock()
			}
		}()
	}

	wg.Wait()
	elapsed := time.Since(start)
	tt := blackhole.GetTTStats()

	msgFinal := fmt.Sprintf("Task %d finished! Solved %d positions in %s. Total Nodes: %d. TT Probes: %d, Hits: %d (%.1f%%)",
		taskIdx, numPositions, elapsed, totalNodes, tt.Probes, tt.Hits, tt.HitRate()*100)
	logJSON(map[string]interface{}{
		"severity":    "INFO",
		"message":     msgFinal,
		"task_index":  taskIdx,
		"completed":   numPositions,
		"total":       numPositions,
		"percent":     100.0,
		"nodes":       totalNodes,
		"elapsed_sec": elapsed.Seconds(),
		"tt_probes":   tt.Probes,
		"tt_hits":     tt.Hits,
		"tt_hit_rate": tt.HitRate(),
	})

	// Write result
	res := TaskResult{
		TaskIndex:      taskIdx,
		Nodes:          totalNodes,
		TTProbes:       tt.Probes,
		TTHits:         tt.Hits,
		TTCutoffs:      tt.Cutoffs,
		ElapsedSeconds: elapsed.Seconds(),
		Entries:        bookEntries,
	}

	filename := fmt.Sprintf("task_%d.json", taskIdx)
	localPath := filename
	if localDir != "" {
		_ = os.MkdirAll(localDir, 0755)
		localPath = filepath.Join(localDir, filename)
	}

	file, err := os.Create(localPath)
	if err != nil {
		fmt.Printf("Error creating output file: %v\n", err)
		os.Exit(1)
	}
	defer file.Close()

	enc := json.NewEncoder(file)
	if err := enc.Encode(res); err != nil {
		fmt.Printf("Error serializing output JSON: %v\n", err)
		os.Exit(1)
	}

	if bucket != "" {
		fmt.Printf("Task %d: Syncing %s to GCS gs://%s/results/%s...\n", taskIdx, filename, bucket, filename)
		dest := fmt.Sprintf("results/%s", filename)
		if err := uploadToGCS(bucket, localPath, dest); err != nil {
			fmt.Printf("GCS Sync Error: %v\n", err)
			os.Exit(1)
		}
		// Clean up local file after successful sync
		_ = os.Remove(localPath)
	}
}

// 3. COMPILE ALL CHUNKS INTO FINAL OPENING BOOK
func runCompile(bucket, outFile string, winLoss bool) {
	fmt.Printf("Starting compilation of opening book. Output target: %s\n", outFile)

	// 1. Gather all tasks results
	localCache := "tmp_results"
	_ = os.MkdirAll(localCache, 0755)

	if bucket != "" {
		fmt.Printf("Downloading results from GCS bucket gs://%s/results/...\n", bucket)
		destDir := localCache + "/"
		// Use parallel gsutil rsync or gcloud storage rsync
		cmd := exec.Command("gcloud", "storage", "rsync", "-r", fmt.Sprintf("gs://%s/results/", bucket), destDir)
		if output, err := cmd.CombinedOutput(); err != nil {
			fmt.Printf("gcloud rsync failed: %s\nTrying gsutil...\n", string(output))
			fallbackCmd := exec.Command("gsutil", "-m", "rsync", "-r", fmt.Sprintf("gs://%s/results/", bucket), destDir)
			if fbOutput, fbErr := fallbackCmd.CombinedOutput(); fbErr != nil {
				fmt.Printf("Failed to sync GCS bucket: %v. Output: %s\n", fbErr, string(fbOutput))
				os.Exit(1)
			}
		}
	} else {
		fmt.Println("No GCS bucket provided. Assuming result JSON files are in ./results/")
		localCache = "results"
	}

	files, err := os.ReadDir(localCache)
	if err != nil {
		fmt.Printf("Error reading cache directory: %v\n", err)
		os.Exit(1)
	}

	book := make(map[uint64]blackhole.BookEntry)
	var processedTasks []int

	for _, f := range files {
		if !strings.HasPrefix(f.Name(), "task_") || !strings.HasSuffix(f.Name(), ".json") {
			continue
		}
		path := filepath.Join(localCache, f.Name())
		data, err := os.ReadFile(path)
		if err != nil {
			fmt.Printf("Error reading file %s: %v\n", f.Name(), err)
			os.Exit(1)
		}

		var res TaskResult
		if err := json.Unmarshal(data, &res); err != nil {
			fmt.Printf("Error parsing file %s: %v\n", f.Name(), err)
			os.Exit(1)
		}

		for _, entry := range res.Entries {
			h, err := strconv.ParseUint(entry.Hash, 16, 64)
			if err != nil {
				fmt.Printf("Invalid hash in file %s: %v\n", f.Name(), err)
				os.Exit(1)
			}
			book[h] = entry
		}
		processedTasks = append(processedTasks, res.TaskIndex)
	}

	fmt.Printf("Loaded %d ply-5 entries from %d task chunk files.\n", len(book), len(processedTasks))

	// 2. Perform bottom-up backup search for plies 0 to 4
	fmt.Println("Calculating perfect-play scores for plies 0 to 4...")
	rootBoard := blackhole.NewMutableBoard()

	var backupSolve func(board *blackhole.MutableBoard, line []int8) (int, error)
	backupSolve = func(board *blackhole.MutableBoard, line []int8) (int, error) {
		h := board.CanonicalHash()
		if entry, ok := book[h]; ok {
			return entry.Score, nil
		}

		if int(board.Filled()) == 5 {
			return 0, fmt.Errorf("missing ply 5 state in loaded tasks: hash %016x, line %v", h, line)
		}

		moves := orderedMoves(board)
		maximizing := board.NextMove() > 0
		bestScore := -1000
		if !maximizing {
			bestScore = 1000
		}
		bestMove := int8(-1)
		moveScores := make([]blackhole.BookMoveScore, 0, len(moves))

		for _, move := range moves {
			board.Play(move)
			score, err := backupSolve(board, append(line, move))
			board.Undo()
			if err != nil {
				return 0, err
			}
			moveScores = append(moveScores, blackhole.BookMoveScore{Move: move, Score: score})
			if maximizing {
				if score > bestScore {
					bestScore = score
					bestMove = move
				}
			} else {
				if score < bestScore {
					bestScore = score
					bestMove = move
				}
			}
		}

		entry := blackhole.BookEntry{
			Version:    1,
			Hash:       fmt.Sprintf("%016x", h),
			Ply:        board.Filled(),
			NextMove:   board.NextMove(),
			Score:      bestScore,
			BestMove:   bestMove,
			Moves:      moveScores,
			Cells:      board.Cells(),
			UseWinLoss: winLoss,
		}
		book[h] = entry
		return bestScore, nil
	}

	rootScore, err := backupSolve(rootBoard, nil)
	if err != nil {
		fmt.Printf("Validation error during compile: %v\n", err)
		os.Exit(1)
	}

	fmt.Printf("Root solved successfully! Score: %d. Total compiled book size: %d entries.\n", rootScore, len(book))

	// 3. Write final unified JSONL opening book
	outF, err := os.Create(outFile)
	if err != nil {
		fmt.Printf("Error creating output book file: %v\n", err)
		os.Exit(1)
	}
	defer outF.Close()

	writer := bufio.NewWriter(outF)
	enc := json.NewEncoder(writer)

	// Sort entries by ply, then hash to make the file deterministic
	var keys []uint64
	for k := range book {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		ei, ej := book[keys[i]], book[keys[j]]
		if ei.Ply != ej.Ply {
			return ei.Ply < ej.Ply
		}
		return keys[i] < keys[j]
	})

	for _, k := range keys {
		if err := enc.Encode(book[k]); err != nil {
			fmt.Printf("Error encoding book entry: %v\n", err)
			os.Exit(1)
		}
	}
	_ = writer.Flush()
	fmt.Printf("Opening book written to %s successfully.\n", outFile)
}

// 4. QUERY GCS FOR DETAILED STATUS REPORT
func runStatus(bucket string, totalTasks int) {
	if bucket == "" {
		fmt.Println("Error: GCS bucket is required to fetch status.")
		os.Exit(1)
	}

	fmt.Printf("Fetching run status from GCS bucket gs://%s/results/...\n", bucket)

	// List all files in the results/ folder
	cmd := exec.Command("gcloud", "storage", "ls", fmt.Sprintf("gs://%s/results/task_*.json", bucket))
	output, err := cmd.CombinedOutput()
	if err != nil {
		// Fallback to gsutil
		fallbackCmd := exec.Command("gsutil", "ls", fmt.Sprintf("gs://%s/results/task_*.json", bucket))
		output, err = fallbackCmd.CombinedOutput()
	}

	if err != nil {
		if strings.Contains(string(output), "One or more URLs matched no objects") || strings.Contains(string(output), "matched no objects") {
			fmt.Printf("Progress: 0 / %d chunks completed (0.0%%)\n", totalTasks)
			return
		}
		fmt.Printf("Error checking GCS bucket: %v\nOutput: %s\n", err, string(output))
		os.Exit(1)
	}

	lines := strings.Split(strings.TrimSpace(string(output)), "\n")
	var completedCount int
	for _, l := range lines {
		if strings.TrimSpace(l) != "" {
			completedCount++
		}
	}

	pct := float64(completedCount) * 100.0 / float64(totalTasks)
	fmt.Printf("\n--- Distributed Progress Report ---\n")
	fmt.Printf("Tasks Completed: %d / %d (%.2f%%)\n", completedCount, totalTasks, pct)
	fmt.Printf("Tasks Pending/Running: %d\n", totalTasks-completedCount)

	if completedCount == 0 {
		return
	}

	// Read dynamic stats by downloading the files into a temp cache
	localCache := "tmp_status_cache"
	_ = os.MkdirAll(localCache, 0755)

	fmt.Println("Syncing result stats files to compute aggregate metrics...")
	syncCmd := exec.Command("gcloud", "storage", "rsync", "-r", fmt.Sprintf("gs://%s/results/", bucket), localCache)
	if syncOutput, syncErr := syncCmd.CombinedOutput(); syncErr != nil {
		fallbackSync := exec.Command("gsutil", "-m", "rsync", "-r", fmt.Sprintf("gs://%s/results/", bucket), localCache)
		_ = fallbackSync.Run()
		_ = syncOutput
	}

	files, err := os.ReadDir(localCache)
	if err != nil {
		return
	}

	var (
		totalNodes   uint64
		totalProbes  uint64
		totalHits    uint64
		totalCutoffs uint64
		totalElapsed float64
	)

	for _, f := range files {
		if !strings.HasPrefix(f.Name(), "task_") || !strings.HasSuffix(f.Name(), ".json") {
			continue
		}
		path := filepath.Join(localCache, f.Name())
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}

		var res TaskResult
		if err := json.Unmarshal(data, &res); err == nil {
			totalNodes += res.Nodes
			totalProbes += res.TTProbes
			totalHits += res.TTHits
			totalCutoffs += res.TTCutoffs
			totalElapsed += res.ElapsedSeconds
		}
	}

	avgElapsed := totalElapsed / float64(completedCount)

	fmt.Printf("Total Nodes Searched: %d\n", totalNodes)
	fmt.Printf("Aggregated TT Probes: %d\n", totalProbes)
	if totalProbes > 0 {
		fmt.Printf("Aggregated TT Hit Rate: %.1f%% (Hits: %d)\n", float64(totalHits)*100.0/float64(totalProbes), totalHits)
		fmt.Printf("Aggregated TT Cutoff Rate: %.1f%% (Cutoffs: %d)\n", float64(totalCutoffs)*100.0/float64(totalProbes), totalCutoffs)
	}
	fmt.Printf("Average Task Duration: %s\n", time.Duration(avgElapsed*float64(time.Second)).Round(time.Second))
	if completedCount < totalTasks {
		// Calculate a highly simplified VM fleet capacity estimate
		fmt.Printf("Estimated Single-Thread Core-Hours Remaining: %.1f hours\n", (float64(totalTasks-completedCount)*avgElapsed)/3600.0)
	}
}

// STATIC ORDERED MOVES HELPERS
func orderedMoves(b *blackhole.MutableBoard) []int8 {
	mask := b.Mask()
	var moves []int8
	for i := int8(0); i < int8(blackhole.CellCount); i++ {
		if mask&(uint32(1)<<uint(i)) != 0 {
			moves = append(moves, i)
		}
	}

	sort.Slice(moves, func(i, j int) bool {
		ni := len(b.GetNeighbors(int(moves[i])))
		nj := len(b.GetNeighbors(int(moves[j])))
		if ni != nj {
			return ni > nj
		}
		return moves[i] < moves[j]
	})
	return moves
}

func uploadToGCS(bucket, localFile, remotePath string) error {
	client := &http.Client{Timeout: 10 * time.Second}
	req, err := http.NewRequest("GET", "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", nil)
	if err != nil {
		return uploadToGCSFallback(bucket, localFile, remotePath)
	}
	req.Header.Set("Metadata-Flavor", "Google")
	resp, err := client.Do(req)
	if err != nil {
		return uploadToGCSFallback(bucket, localFile, remotePath)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return uploadToGCSFallback(bucket, localFile, remotePath)
	}

	var tokenResp struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&tokenResp); err != nil {
		return err
	}

	file, err := os.Open(localFile)
	if err != nil {
		return err
	}
	defer file.Close()

	fileInfo, err := file.Stat()
	if err != nil {
		return err
	}

	url := fmt.Sprintf("https://storage.googleapis.com/%s/%s", bucket, remotePath)
	putReq, err := http.NewRequest("PUT", url, file)
	if err != nil {
		return err
	}
	putReq.Header.Set("Authorization", "Bearer "+tokenResp.AccessToken)
	putReq.Header.Set("Content-Type", "application/json")
	putReq.Header.Set("Content-Length", strconv.FormatInt(fileInfo.Size(), 10))

	putResp, err := client.Do(putReq)
	if err != nil {
		return err
	}
	defer putResp.Body.Close()

	if putResp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(putResp.Body)
		return fmt.Errorf("GCS PUT upload returned status %d: %s", putResp.StatusCode, string(body))
	}

	return nil
}

func uploadToGCSFallback(bucket, localFile, remotePath string) error {
	dest := fmt.Sprintf("gs://%s/%s", bucket, remotePath)
	cmd := exec.Command("gcloud", "storage", "cp", localFile, dest)
	if output, err := cmd.CombinedOutput(); err != nil {
		fallbackCmd := exec.Command("gsutil", "cp", localFile, dest)
		if fbOutput, fbErr := fallbackCmd.CombinedOutput(); fbErr != nil {
			return fmt.Errorf("upload failed: %v. Output: %s", fbErr, string(fbOutput))
		}
		_ = output
	}
	return nil
}

func logJSON(data map[string]interface{}) {
	if b, err := json.Marshal(data); err == nil {
		fmt.Println(string(b))
	} else {
		fmt.Printf("logging error: %v\n", err)
	}
}

func gcsFileExists(bucket, path string) bool {
	client := &http.Client{Timeout: 5 * time.Second}
	req, err := http.NewRequest("GET", "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", nil)
	if err != nil {
		return gcsFileExistsFallback(bucket, path)
	}
	req.Header.Set("Metadata-Flavor", "Google")
	resp, err := client.Do(req)
	if err != nil {
		return gcsFileExistsFallback(bucket, path)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return gcsFileExistsFallback(bucket, path)
	}

	var tokenResp struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&tokenResp); err != nil {
		return gcsFileExistsFallback(bucket, path)
	}

	url := fmt.Sprintf("https://storage.googleapis.com/%s/%s", bucket, path)
	headReq, err := http.NewRequest("HEAD", url, nil)
	if err != nil {
		return false
	}
	headReq.Header.Set("Authorization", "Bearer "+tokenResp.AccessToken)

	headResp, err := client.Do(headReq)
	if err != nil {
		return false
	}
	defer headResp.Body.Close()

	return headResp.StatusCode == http.StatusOK
}

func gcsFileExistsFallback(bucket, path string) bool {
	dest := fmt.Sprintf("gs://%s/%s", bucket, path)
	cmd := exec.Command("gcloud", "storage", "ls", dest)
	if err := cmd.Run(); err == nil {
		return true
	}
	fallbackCmd := exec.Command("gsutil", "ls", dest)
	return fallbackCmd.Run() == nil
}
