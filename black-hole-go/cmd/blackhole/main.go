package main

import (
	"fmt"
	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	b := blackhole.NewMutableBoard()
	// Fill every cell except one chosen hole.
	for i := int8(0); i < blackhole.CellCount; i++ {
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
