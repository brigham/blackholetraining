package main

import (
	"fmt"
	"math/rand"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	rand.Seed(time.Now().UnixNano())

	for x := blackhole.GameOverPly - 1; x >= 0; x-- {
		b := blackhole.NewMutableBoard()

		for i := 0; i < x; i++ {
			empty := b.EmptyIndices()
			if len(empty) == 0 {
				break
			}
			move := empty[rand.Intn(len(empty))]
			b.Play(move)
		}

		fmt.Printf("Testing Depth: x=%d (Remaining: %d)\n", x, blackhole.CellCount-x)

		blackhole.ClearTT()
		blackhole.Nodes = 0
		start := time.Now()
		move, score := blackhole.GetBestMove(b, true)

		elapsed := time.Since(start)

		fmt.Printf("  Best move: %d, Score: %d\n", move, score)
		fmt.Printf("  Time: %s\n", elapsed)
		fmt.Printf("  Nodes: %d\n", blackhole.Nodes)
		fmt.Printf("  Nodes/sec: %.2fM\n", float64(blackhole.Nodes)/elapsed.Seconds()/1000000.0)
		fmt.Println("--------------------------------------------------")
	}
}
