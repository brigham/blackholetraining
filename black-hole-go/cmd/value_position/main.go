// value_position reads JSONL requests {"id":N,"moves":[...]} on stdin and
// returns the exact minimax value of the resulting position (P1-positive
// margin), one JSON object per line. Unlike evaluate_position it does NOT
// score every child — just the root value with a full alpha-beta window —
// which is ~an order of magnitude cheaper. Requests are solved by a worker
// pool sharing the global lockless TT.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"sync"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type request struct {
	ID    int    `json:"id"`
	Moves []int8 `json:"moves"`
}

type response struct {
	ID    int    `json:"id"`
	Score int    `json:"score"`
	Error string `json:"error,omitempty"`
}

func main() {
	var reqs []request
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1024), 1024*1024)
	for scanner.Scan() {
		var r request
		if err := json.Unmarshal(scanner.Bytes(), &r); err != nil {
			fmt.Fprintln(os.Stderr, "bad request:", err)
			os.Exit(1)
		}
		reqs = append(reqs, r)
	}

	// Results are streamed as they complete (and flushed per line) so a killed
	// run keeps its work; already-solved ids can be skipped via -skip file.
	var mu sync.Mutex
	enc := json.NewEncoder(os.Stdout)
	jobs := make(chan int)
	var wg sync.WaitGroup
	workers := runtime.NumCPU()
	var done int64
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				r := solve(reqs[i])
				mu.Lock()
				_ = enc.Encode(r)
				done++
				if done%100 == 0 {
					fmt.Fprintf(os.Stderr, "solved %d/%d\n", done, len(reqs))
				}
				mu.Unlock()
			}
		}()
	}
	for i := range reqs {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
}

func solve(req request) response {
	b := blackhole.NewMutableBoard()
	for _, m := range req.Moves {
		if m < 0 || m >= blackhole.CellCount || b.Mask()&(uint32(1)<<uint(m)) == 0 {
			return response{ID: req.ID, Error: fmt.Sprintf("illegal move %d", m)}
		}
		b.Play(m)
	}
	if b.IsGameOver() {
		return response{ID: req.ID, Score: b.Score()}
	}
	_, score := blackhole.GetBestMove(b, false)
	return response{ID: req.ID, Score: score}
}
