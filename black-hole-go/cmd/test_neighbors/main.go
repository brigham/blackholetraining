package main

import (
	"fmt"
	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	b := blackhole.NewMutableBoard()

	for i := 0; i < blackhole.CellCount; i++ {
		ns := b.GetNeighbors(i)
		fmt.Printf("Index %d (%c): %v\n", i, 'A'+i, ns)
	}
}
