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

var gitCommit = "unknown"

type TaskResult struct {
	TaskIndex      int                   `json:"task_index"`
	Nodes          uint64                `json:"nodes"`
	TTProbes       uint64                `json:"tt_probes"`
	TTHits         uint64                `json:"tt_hits"`
	TTCutoffs      uint64                `json:"tt_cutoffs"`
	ElapsedSeconds float64               `json:"elapsed_seconds"`
	Entries        []blackhole.BookEntry `json:"entries"`
	Ply            int                   `json:"ply,omitempty"`
	Provenance     string                `json:"provenance,omitempty"`
	Commit         string                `json:"commit,omitempty"`
}

func main() {
	mode := flag.String("mode", "count", "execution mode: count, worker, compile, status, deploy")
	taskIndexFlag := flag.Int("task-index", -1, "task index (default reads BATCH_TASK_INDEX env var)")
	totalTasks := flag.Int("total-tasks", 10173, "total number of partition tasks")
	ply := flag.Int("ply", 5, "ply of the book frontier layer that workers solve")
	bucket := flag.String("bucket", "", "GCS bucket name for syncs")
	localOutput := flag.String("local-output", "", "directory for local outputs (instead of GCS)")
	outputFile := flag.String("output", "../opening-book/book_v4.jsonl", "output file name for compile mode")
	resultsDir := flag.String("results-dir", "", "local task-result store for compile mode (default ../opening-book/<results prefix>)")
	workers := flag.Int("workers", 0, "number of worker threads; 0 defaults to CPU count")
	winLoss := flag.Bool("win-loss", false, "solve for Win/Loss/Draw instead of exact score margin")

	// Deploy-specific flags
	project := flag.String("project", "", "GCP project ID")
	region := flag.String("region", "us-central1", "GCP region")
	parallelism := flag.Int("parallelism", 10, "max VM instance parallelism limit")
	runTasks := flag.Int("run-tasks", -1, "number of tasks to run (defaults to total-tasks)")
	machineType := flag.String("machine-type", "e2-standard-8", "GCE machine type for workers")
	deployRust := flag.Bool("rust", false, "deploy the Rust solver binary instead of Go")
	taskOffset := flag.Int("task-offset", 0, "offset for starting task index on GCP Batch array")

	flag.Parse()

	if *ply < 1 || *ply >= blackhole.CellCount {
		fmt.Printf("Invalid --ply %d\n", *ply)
		os.Exit(1)
	}
	prefix := resultsPrefix(*ply)
	if *resultsDir == "" {
		*resultsDir = filepath.Join("..", "opening-book", prefix)
	}

	// Default GCS bucket if empty based on project ID. A worker writing to
	// --local-output never touches GCS, so it gets no default bucket.
	if *bucket == "" && *project != "" && !(*mode == "worker" && *localOutput != "") {
		*bucket = "black-hole-checkpoints-" + *project
	}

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
		runCount(*ply)
	case "worker":
		runWorker(*ply, taskIdx, *totalTasks, *bucket, *localOutput, *workers, *winLoss)
	case "compile":
		runCompile(*ply, *bucket, *resultsDir, *outputFile, *winLoss)
	case "status":
		runStatus(*ply, *bucket, *totalTasks)
	case "deploy":
		runDeploy(*ply, *project, *region, *bucket, *machineType, *totalTasks, *runTasks, *parallelism, *winLoss, *deployRust, *taskOffset)
	default:
		fmt.Printf("Unknown mode: %s\n", *mode)
		os.Exit(1)
	}
}

// resultsPrefix is the GCS (and local) directory holding task results for a
// frontier ply. Ply 5 keeps the historical "results" prefix; other plies get
// their own prefix so a worker never mistakes another layer's task_<i>.json
// for its own finished result.
func resultsPrefix(ply int) string {
	if ply == 5 {
		return "results"
	}
	return fmt.Sprintf("results_ply%d", ply)
}

// 1. GENERATE ALL DETERMINISTIC CANONICAL STATES AT THE FRONTIER PLY
func generateAllStates(ply int) [][]int8 {
	board := blackhole.NewMutableBoard()
	seen := make(map[uint64]struct{})
	var result [][]int8
	var dfs func(line []int8)

	dfs = func(line []int8) {
		if int(board.Filled()) == ply {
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

func runCount(ply int) {
	start := time.Now()
	fmt.Printf("Generating all canonical ply %d states...\n", ply)
	states := generateAllStates(ply)
	fmt.Printf("Generated %d states in %s\n", len(states), time.Since(start))
}

// 2. RUN WORKER TASK SLICE
func runWorker(ply, taskIdx, totalTasks int, bucket, localDir string, numWorkers int, winLoss bool) {
	if taskIdx < 0 || taskIdx >= totalTasks {
		fmt.Printf("Invalid task index %d (total tasks: %d)\n", taskIdx, totalTasks)
		os.Exit(1)
	}

	// Check if results file already exists in GCS (for auto-resume)
	if bucket != "" {
		remotePath := fmt.Sprintf("%s/task_%d.json", resultsPrefix(ply), taskIdx)
		if gcsFileExists(bucket, remotePath) {
			fmt.Printf("Task %d: Result file already exists in GCS. Skipping.\n", taskIdx)
			return
		}
	}

	start := time.Now()
	allStates := generateAllStates(ply)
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
				// Reconstruct board state at the frontier ply
				*workerBoard = *blackhole.NewMutableBoard()
				for _, move := range j.line {
					workerBoard.Play(move)
				}

				// Solve each child move to the end of the game using package EvaluateMoves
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
		Ply:            ply,
		Provenance:     "go",
		Commit:         gitCommit,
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
		dest := fmt.Sprintf("%s/%s", resultsPrefix(ply), filename)
		fmt.Printf("Task %d: Syncing %s to GCS gs://%s/%s...\n", taskIdx, filename, bucket, dest)
		if err := uploadToGCS(bucket, localPath, dest); err != nil {
			fmt.Printf("GCS Sync Error: %v\n", err)
			os.Exit(1)
		}
		// Clean up local file after successful sync
		_ = os.Remove(localPath)
	}
}

// 3. COMPILE ALL CHUNKS INTO FINAL OPENING BOOK
func runCompile(ply int, bucket, resultsDir, outFile string, winLoss bool) {
	fmt.Printf("Starting compilation of opening book. Output target: %s\n", outFile)

	// 1. Gather all tasks results
	localCache := resultsDir
	_ = os.MkdirAll(localCache, 0755)

	if bucket != "" {
		src := fmt.Sprintf("gs://%s/%s/", bucket, resultsPrefix(ply))
		fmt.Printf("Downloading results from GCS %s...\n", src)
		destDir := localCache + "/"
		// Use parallel gsutil rsync or gcloud storage rsync
		cmd := exec.Command("gcloud", "storage", "rsync", "-r", src, destDir)
		if output, err := cmd.CombinedOutput(); err != nil {
			fmt.Printf("gcloud rsync failed: %s\nTrying gsutil...\n", string(output))
			fallbackCmd := exec.Command("gsutil", "-m", "rsync", "-r", src, destDir)
			if fbOutput, fbErr := fallbackCmd.CombinedOutput(); fbErr != nil {
				fmt.Printf("Failed to sync GCS bucket: %v. Output: %s\n", fbErr, string(fbOutput))
				os.Exit(1)
			}
		}
	} else {
		fmt.Printf("No GCS bucket provided. Using task results in %s.\n", localCache)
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
		// Results written before the ply field existed are all ply 5.
		resPly := res.Ply
		if resPly == 0 {
			resPly = 5
		}
		if resPly != ply {
			fmt.Printf("File %s holds ply-%d results, expected ply %d\n", f.Name(), resPly, ply)
			os.Exit(1)
		}

		for _, entry := range res.Entries {
			h, err := strconv.ParseUint(entry.Hash, 16, 64)
			if err != nil {
				fmt.Printf("Invalid hash in file %s: %v\n", f.Name(), err)
				os.Exit(1)
			}
			if int(entry.Ply) != ply {
				fmt.Printf("Entry %s in file %s is at ply %d, expected ply %d\n", entry.Hash, f.Name(), entry.Ply, ply)
				os.Exit(1)
			}
			book[h] = entry
		}
		processedTasks = append(processedTasks, res.TaskIndex)
	}

	fmt.Printf("Loaded %d ply-%d entries from %d task chunk files.\n", len(book), ply, len(processedTasks))

	// 2. Perform bottom-up backup search for plies 0 to ply-1
	fmt.Printf("Calculating perfect-play scores for plies 0 to %d...\n", ply-1)
	rootBoard := blackhole.NewMutableBoard()

	var backupSolve func(board *blackhole.MutableBoard, line []int8) (int, error)
	backupSolve = func(board *blackhole.MutableBoard, line []int8) (int, error) {
		h := board.CanonicalHash()
		if entry, ok := book[h]; ok {
			return entry.Score, nil
		}

		if int(board.Filled()) == ply {
			return 0, fmt.Errorf("missing ply %d state in loaded tasks: hash %016x, line %v", ply, h, line)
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
func runStatus(ply int, bucket string, totalTasks int) {
	if bucket == "" {
		fmt.Println("Error: GCS bucket is required to fetch status.")
		os.Exit(1)
	}

	src := fmt.Sprintf("gs://%s/%s/", bucket, resultsPrefix(ply))
	fmt.Printf("Fetching run status from GCS %s...\n", src)

	// List all files in the results folder
	cmd := exec.Command("gcloud", "storage", "ls", src+"task_*.json")
	output, err := cmd.CombinedOutput()
	if err != nil {
		// Fallback to gsutil
		fallbackCmd := exec.Command("gsutil", "ls", src+"task_*.json")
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
	if ply != 5 {
		localCache = fmt.Sprintf("tmp_status_cache_ply%d", ply)
	}
	_ = os.MkdirAll(localCache, 0755)

	fmt.Println("Syncing result stats files to compute aggregate metrics...")
	syncCmd := exec.Command("gcloud", "storage", "rsync", "-r", src, localCache)
	if syncOutput, syncErr := syncCmd.CombinedOutput(); syncErr != nil {
		fallbackSync := exec.Command("gsutil", "-m", "rsync", "-r", src, localCache)
		_ = fallbackSync.Run()
		_ = syncOutput
	}

	files, err := os.ReadDir(localCache)
	if err != nil {
		return
	}

	type ProvStats struct {
		Count        int
		TotalNodes   uint64
		TotalProbes  uint64
		TotalHits    uint64
		TotalCutoffs uint64
		TotalElapsed float64
		Commits      map[string]int
	}

	statsMap := make(map[string]*ProvStats)
	var parsedCount int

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
			p := res.Provenance
			if p == "" {
				p = "go"
			}
			c := res.Commit
			if c == "" {
				c = "unknown"
			}
			s, ok := statsMap[p]
			if !ok {
				s = &ProvStats{Commits: make(map[string]int)}
				statsMap[p] = s
			}
			s.Count++
			s.TotalNodes += res.Nodes
			s.TotalProbes += res.TTProbes
			s.TotalHits += res.TTHits
			s.TotalCutoffs += res.TTCutoffs
			s.TotalElapsed += res.ElapsedSeconds
			s.Commits[c]++
			parsedCount++
		}
	}

	if parsedCount > 0 {
		var totalElapsed float64
		for p, s := range statsMap {
			avgElapsed := s.TotalElapsed / float64(s.Count)
			totalElapsed += s.TotalElapsed
			fmt.Printf("\n--- Provenance: %s ---\n", strings.ToUpper(p))
			fmt.Printf("  Tasks Completed: %d\n", s.Count)
			var commitList []string
			for commitHash, count := range s.Commits {
				commitList = append(commitList, fmt.Sprintf("%s (%d tasks)", commitHash, count))
			}
			sort.Strings(commitList)
			fmt.Printf("  Commits: %s\n", strings.Join(commitList, ", "))
			fmt.Printf("  Total Nodes Searched: %d\n", s.TotalNodes)
			fmt.Printf("  Average Task Duration: %s\n", time.Duration(avgElapsed*float64(time.Second)).Round(time.Second))
			if s.TotalProbes > 0 {
				fmt.Printf("  Aggregated TT Hit Rate: %.1f%% (Hits: %d)\n", float64(s.TotalHits)*100.0/float64(s.TotalProbes), s.TotalHits)
				fmt.Printf("  Aggregated TT Cutoff Rate: %.1f%% (Cutoffs: %d)\n", float64(s.TotalCutoffs)*100.0/float64(s.TotalProbes), s.TotalCutoffs)
			}
		}
		if completedCount < totalTasks {
			overallAvgElapsed := totalElapsed / float64(parsedCount)
			fmt.Printf("\nEstimated Single-Thread Core-Hours Remaining: %.1f hours\n", (float64(totalTasks-completedCount)*overallAvgElapsed)/3600.0)
		}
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

func runDeploy(ply int, project, region, bucket, machineType string, totalTasks, runTasks, parallelism int, winLoss, rust bool, taskOffset int) {
	if project == "" {
		fmt.Fprintln(os.Stderr, "Error: --project is required for deployment")
		os.Exit(1)
	}
	if bucket == "" {
		fmt.Println("Error: --bucket is required for deployment")
		os.Exit(1)
	}
	if runTasks == -1 {
		runTasks = totalTasks - taskOffset
	}
	if runTasks+taskOffset > totalTasks {
		fmt.Printf("Error: --run-tasks (%d) + --task-offset (%d) cannot exceed --total-tasks (%d)\n", runTasks, taskOffset, totalTasks)
		os.Exit(1)
	}

	if rust {
		fmt.Println("=== 1. Deploying Rust solver (pre-built) ===")
		rustBinPath := "../black-hole-rust/target/x86_64-unknown-linux-musl/release/black-hole-rust"
		if _, err := os.Stat(rustBinPath); os.IsNotExist(err) {
			fmt.Printf("Error: Rust binary not found at %s\nPlease run 'cargo build --release --target x86_64-unknown-linux-musl' inside the dev container first.\n", rustBinPath)
			os.Exit(1)
		}
		_ = os.MkdirAll("bin", 0755)
		srcFile, err := os.Open(rustBinPath)
		if err != nil {
			fmt.Printf("Error opening Rust binary: %v\n", err)
			os.Exit(1)
		}
		defer srcFile.Close()

		destFile, err := os.OpenFile("bin/solve_v4_linux", os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0755)
		if err != nil {
			fmt.Printf("Error creating destination binary: %v\n", err)
			os.Exit(1)
		}
		defer destFile.Close()

		if _, err := io.Copy(destFile, srcFile); err != nil {
			fmt.Printf("Error copying Rust binary: %v\n", err)
			os.Exit(1)
		}
		fmt.Println("Copied Rust binary successfully to bin/solve_v4_linux")
	} else {
		fmt.Println("=== 1. Building solve_v4 for Linux (amd64) ===")
		gitCmd := exec.Command("git", "rev-parse", "--short", "HEAD")
		var hash string
		if out, err := gitCmd.Output(); err == nil {
			hash = strings.TrimSpace(string(out))
		} else {
			hash = "unknown"
		}
		buildCmd := exec.Command("go", "build", "-ldflags", fmt.Sprintf("-X main.gitCommit=%s", hash), "-o", "bin/solve_v4_linux", "./cmd/solve_v4")
		buildCmd.Env = append(os.Environ(), "GOOS=linux", "GOARCH=amd64")
		if output, err := buildCmd.CombinedOutput(); err != nil {
			fmt.Printf("Build failed: %v\nOutput:\n%s\n", err, string(output))
			os.Exit(1)
		}
		fmt.Println("Build successful: bin/solve_v4_linux")
	}

	fmt.Printf("=== 2. Uploading binary to GCS gs://%s/bin/solve_v4_linux ===\n", bucket)
	if err := uploadToGCSFallback(bucket, "bin/solve_v4_linux", "bin/solve_v4_linux"); err != nil {
		fmt.Printf("Failed to upload binary: %v\n", err)
		os.Exit(1)
	}
	fmt.Println("Upload successful.")

	fmt.Println("=== 3. Generating GCP Batch Job Config ===")
	memoryMib := 32768
	ttBits := 30

	if strings.Contains(machineType, "highcpu-8") {
		if strings.Contains(machineType, "c3-highcpu-8") {
			memoryMib = 16384
			ttBits = 29
		} else {
			memoryMib = 8192
			ttBits = 28
		}
	}

	winLossArg := ""
	if winLoss {
		winLossArg = " --win-loss"
	}

	taskIndexArg := "$BATCH_TASK_INDEX"
	if taskOffset > 0 {
		taskIndexArg = fmt.Sprintf("$(($BATCH_TASK_INDEX + %d))", taskOffset)
	}

	scriptText := fmt.Sprintf(
		"export TT_BITS=%d && TOKEN=$(curl -s -H \"Metadata-Flavor: Google\" http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token | python3 -c \"import sys, json; print(json.load(sys.stdin)['access_token'])\") && curl -s -H \"Authorization: Bearer $TOKEN\" -o /tmp/solve_v4 https://storage.googleapis.com/%s/bin/solve_v4_linux && chmod +x /tmp/solve_v4 && /tmp/solve_v4 --mode=worker --ply=%d --task-index=%s --total-tasks=%d --bucket=%s%s",
		ttBits, bucket, ply, taskIndexArg, totalTasks, bucket, winLossArg,
	)

	jobConfig := map[string]interface{}{
		"taskGroups": []interface{}{
			map[string]interface{}{
				"taskCount":        strconv.Itoa(runTasks),
				"parallelism":      strconv.Itoa(parallelism),
				"taskCountPerNode": 1,
				"taskSpec": map[string]interface{}{
					"runnables": []interface{}{
						map[string]interface{}{
							"script": map[string]interface{}{
								"text": scriptText,
							},
						},
					},
					"computeResource": map[string]interface{}{
						"cpuMilli":  "8000",
						"memoryMib": strconv.Itoa(memoryMib),
					},
					"maxRunDuration": "3600s",
					"maxRetryCount":  3,
				},
			},
		},
		"allocationPolicy": map[string]interface{}{
			"network": map[string]interface{}{
				"networkInterfaces": []interface{}{
					map[string]interface{}{
						"network":             fmt.Sprintf("projects/%s/global/networks/default", project),
						"subnetwork":          fmt.Sprintf("projects/%s/regions/%s/subnetworks/default", project, region),
						"noExternalIpAddress": true,
					},
				},
			},
			"instances": []interface{}{
				map[string]interface{}{
					"policy": func() map[string]interface{} {
						policy := map[string]interface{}{
							"machineType":       machineType,
							"provisioningModel": "SPOT",
						}
						if strings.Contains(machineType, "n2d-") {
							policy["minCpuPlatform"] = "AMD Milan"
						}
						// Boot disks default to pd-balanced, which is SSD-backed and
						// counts against the small SSD_TOTAL_GB quota (500GB/region).
						// At high parallelism that caps us at ~16 VMs. Use pd-standard
						// (HDD, billed to the roomy DISKS_TOTAL_GB quota) where the
						// machine family allows it; c3/c4 require an SSD-class boot disk.
						bootDiskType := "pd-standard"
						if strings.Contains(machineType, "c3-") || strings.Contains(machineType, "c4-") {
							bootDiskType = "pd-balanced"
						}
						policy["bootDisk"] = map[string]interface{}{
							"type":   bootDiskType,
							"sizeGb": "30",
						}
						return policy
					}(),
				},
			},
		},
		"logsPolicy": map[string]interface{}{
			"destination": "CLOUD_LOGGING",
		},
	}

	configBytes, err := json.MarshalIndent(jobConfig, "", "  ")
	if err != nil {
		fmt.Printf("Failed to marshal config: %v\n", err)
		os.Exit(1)
	}

	jobName := fmt.Sprintf("black-hole-solve-v4-ply%d-%s", ply, time.Now().Format("20060102-150405"))
	tmpFile := filepath.Join(os.TempDir(), fmt.Sprintf("%s.json", jobName))
	if err := os.WriteFile(tmpFile, configBytes, 0644); err != nil {
		fmt.Printf("Failed to write config file: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Config file generated at: %s\n", tmpFile)

	fmt.Printf("=== 4. Submitting GCP Batch Job: %s ===\n", jobName)
	submitCmd := exec.Command("gcloud", "batch", "jobs", "submit", jobName,
		"--config="+tmpFile,
		"--location="+region,
		"--project="+project,
	)
	submitCmd.Stdout = os.Stdout
	submitCmd.Stderr = os.Stderr
	if err := submitCmd.Run(); err != nil {
		fmt.Printf("Job submission failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Println("Job submitted successfully!")
}
