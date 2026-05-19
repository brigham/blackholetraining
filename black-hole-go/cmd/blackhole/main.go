package main

import (
	"fmt"
	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	b := blackhole.NewMutableBoard()
	// Indices are 0..20. Neighbors of 2 are 0, 1, 4, 5.
	for i := int8(0); i < 21; i++ {
		if i == 2 {
			continue
		}
		b.Play(i)
	}

	blackhole.PrintBoard(b)
	fmt.Printf("Pieces played: %d, Next move: %d\n", b.Filled(), b.NextMove())
	fmt.Printf("Is Game Over: %v\n", b.IsGameOver())
	fmt.Printf("Score: %d\n", b.Score())
}
