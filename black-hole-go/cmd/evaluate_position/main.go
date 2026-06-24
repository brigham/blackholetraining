package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

type request struct {
	ID    int    `json:"id"`
	Moves []int8 `json:"moves"`
}

type moveScore struct {
	Move  int8 `json:"move"`
	Score int  `json:"score"`
}

type response struct {
	ID            int         `json:"id"`
	Ply           int8        `json:"ply"`
	NextMove      int8        `json:"nextMove"`
	BestMove      int8        `json:"bestMove"`
	Score         int         `json:"score"`
	Moves         []moveScore `json:"moves"`
	Nodes         uint64      `json:"nodes"`
	ElapsedMillis int64       `json:"elapsedMillis"`
	Error         string      `json:"error,omitempty"`
}

func main() {
	tt := flag.String("tt", os.Getenv("SOLVER_TT"), "flat TT checkpoint")
	ttShards := flag.String("tt-shards", os.Getenv("SOLVER_TT_SHARDS"), "TT shard checkpoint directory")
	flag.Parse()

	if *ttShards != "" {
		if err := blackhole.LoadTTShards(*ttShards); err != nil {
			fmt.Fprintf(os.Stderr, "failed to load TT shards %s: %v\n", *ttShards, err)
			os.Exit(1)
		}
		fmt.Fprintf(os.Stderr, "loaded TT shards from %s\n", *ttShards)
	} else if *tt != "" {
		if err := blackhole.LoadTT(*tt); err != nil {
			fmt.Fprintf(os.Stderr, "failed to load TT %s: %v\n", *tt, err)
			os.Exit(1)
		}
		fmt.Fprintf(os.Stderr, "loaded TT from %s\n", *tt)
	} else {
		fmt.Fprintf(os.Stderr, "no TT checkpoint configured; solving with an empty TT (TT_BITS=%s)\n", os.Getenv("TT_BITS"))
	}

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1024), 1024*1024)
	encoder := json.NewEncoder(os.Stdout)

	for scanner.Scan() {
		var req request
		if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
			_ = encoder.Encode(response{Error: err.Error()})
			continue
		}
		_ = encoder.Encode(solve(req))
	}
	if err := scanner.Err(); err != nil {
		fmt.Fprintf(os.Stderr, "stdin error: %v\n", err)
		os.Exit(1)
	}
}

func solve(req request) response {
	start := time.Now()
	board := blackhole.NewMutableBoard()
	for _, move := range req.Moves {
		if move < 0 || move >= blackhole.CellCount {
			return response{ID: req.ID, Error: fmt.Sprintf("illegal move index %d", move)}
		}
		if board.Mask()&(uint32(1)<<uint(move)) == 0 {
			return response{ID: req.ID, Error: fmt.Sprintf("filled move index %d", move)}
		}
		board.Play(move)
	}
	if board.IsGameOver() {
		return response{
			ID:            req.ID,
			Ply:           board.Filled(),
			NextMove:      board.NextMove(),
			BestMove:      -1,
			Score:         board.Score(),
			Moves:         []moveScore{},
			ElapsedMillis: time.Since(start).Milliseconds(),
		}
	}

	before, _ := blackhole.GetStats()
	scored := blackhole.EvaluateMoves(board, false)
	after, _ := blackhole.GetStats()

	bestMove := int8(-1)
	bestScore := 0
	if len(scored) > 0 {
		bestMove = scored[0].Move
		bestScore = scored[0].Score
		for _, ms := range scored[1:] {
			if board.NextMove() > 0 {
				if ms.Score > bestScore {
					bestMove = ms.Move
					bestScore = ms.Score
				}
			} else if ms.Score < bestScore {
				bestMove = ms.Move
				bestScore = ms.Score
			}
		}
	}

	moves := make([]moveScore, len(scored))
	for i, ms := range scored {
		moves[i] = moveScore{Move: ms.Move, Score: ms.Score}
	}
	return response{
		ID:            req.ID,
		Ply:           board.Filled(),
		NextMove:      board.NextMove(),
		BestMove:      bestMove,
		Score:         bestScore,
		Moves:         moves,
		Nodes:         after - before,
		ElapsedMillis: time.Since(start).Milliseconds(),
	}
}
