// Command mcts runs the MCTS+solver prototype from a given opening line, or
// plays a full self-play game, printing the chosen moves. It is a thin driver
// over blackhole.MCTSSearch for eyeballing behavior; cmd/mcts_eval does the
// quantitative validation against the opening book.
package main

import (
	"flag"
	"fmt"
	"math/rand"
	"strconv"
	"strings"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	sims := flag.Int("sims", 2000, "simulation budget per move")
	maxMillis := flag.Int("maxmillis", 0, "wall-clock cap per move in ms (0 = no cap)")
	k := flag.Int("k", 12, "solve exactly once empties <= k")
	c := flag.Float64("c", 1.4, "UCT exploration constant")
	winloss := flag.Bool("winloss", false, "optimize win/loss instead of margin")
	scale := flag.Float64("scale", 10, "value normalization for margin mode")
	solveRollout := flag.Bool("solverollout", false, "rollout by solving at the K-frontier (accurate, slow) instead of random-to-terminal")
	useNet := flag.Bool("net", false, "net-guided PUCT (embedded aznet.bhn) instead of rollouts")
	seed := flag.Int64("seed", 1, "rng seed")
	line := flag.String("line", "", "comma-separated cell indices to replay before searching")
	selfplay := flag.Bool("selfplay", false, "play a full game MCTS vs MCTS")
	flag.Parse()

	cfg := blackhole.MCTSConfig{
		Simulations:  *sims,
		MaxMillis:    *maxMillis,
		K:            *k,
		Exploration:  *c,
		UseWinLoss:   *winloss,
		ValueScale:   *scale,
		SolveRollout: *solveRollout,
		Rng:          rand.New(rand.NewSource(*seed)),
	}
	if *useNet {
		cfg.Net = blackhole.DefaultNet()
		if cfg.Net == nil {
			fmt.Println("net requested but DefaultNet() is nil (non-6-row build or missing weights)")
			return
		}
	}

	board := blackhole.NewMutableBoard()
	if *line != "" {
		for _, tok := range strings.Split(*line, ",") {
			tok = strings.TrimSpace(tok)
			if tok == "" {
				continue
			}
			idx, err := strconv.Atoi(tok)
			if err != nil {
				fmt.Printf("bad move %q: %v\n", tok, err)
				return
			}
			board.Play(int8(idx))
		}
	}

	if *selfplay {
		playGame(board, cfg)
		return
	}

	empties := blackhole.CellCount - int(board.Filled())
	res := blackhole.MCTSSearch(board, cfg)
	fmt.Printf("ply=%d empties=%d nextPiece=%d\n", board.Filled(), empties, board.NextMove())
	fmt.Printf("move=%d value=%.3f proven=%v provenValue=%.1f sims=%d nodes=%d\n",
		res.Move, res.Value, res.Proven, res.ProvenValue, res.Simulations, res.NodeCount)
}

func playGame(board *blackhole.MutableBoard, cfg blackhole.MCTSConfig) {
	for !board.IsGameOver() {
		res := blackhole.MCTSSearch(board, cfg)
		if res.Move < 0 {
			break
		}
		fmt.Printf("ply=%2d piece=%3d -> cell %2d (value=%.3f proven=%v sims=%d)\n",
			board.Filled(), board.NextMove(), res.Move, res.Value, res.Proven, res.Simulations)
		board.Play(res.Move)
	}
	fmt.Printf("final P1-score = %d\n", board.Score())
}
