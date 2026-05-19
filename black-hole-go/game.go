package main

import (
	"fmt"
	"iter"
)

type board struct {
	cells  [][]int
	filled int
}

func (b board) NextMove() int {
	if b.filled%2 == 0 {
		return b.filled/2 + 1
	}

	return -(b.filled/2 + 1)
}

func (b board) isValid(row int, col int) bool {
	return row < len(b.cells) && col >= 0 && col <= row
}

type OutOfBoundsError struct{}

func (e OutOfBoundsError) Error() string {
	return "out of bounds"
}

type FilledCellError struct{}

func (e FilledCellError) Error() string {
	return "cell is already filled"
}

type GameOverError struct{}

func (e GameOverError) Error() string {
	return "game is over"
}

type GameInProgressError struct{}

func (e GameInProgressError) Error() string {
	return "cannot score until game is over"
}

func (b board) Play(row int, col int) (Board, error) {
	if !b.isValid(row, col) {
		return b, OutOfBoundsError{}
	}

	if b.cells[row][col] != 0 {
		return b, FilledCellError{}
	}

	if b.filled >= 20 {
		return b, GameOverError{}
	}

	b.cells[row][col] = b.NextMove()
	b.filled++
	return b, nil
}

func (b board) At(row int, col int) (int, error) {
	if !b.isValid(row, col) {
		return 0, OutOfBoundsError{}
	}

	return b.cells[row][col], nil
}

func (b board) IsGameOver() bool {
	return b.filled >= 20
}

func (b board) Score() (int, error) {
	if !b.IsGameOver() {
		return 0, GameInProgressError{}
	}

	// Identify the unfilled cell
	var row = -1
	var col = -1

outer:
	for i := 0; i < len(b.cells); i++ {
		for j := 0; j <= i; j++ {
			if b.cells[i][j] == 0 {
				row = i
				col = j
				break outer
			}
		}
	}

	if row == -1 {
		panic("no unfilled cell")
	}

	score := 0
	for cell := range around(row, col) {
		fmt.Println(cell)
		score -= b.cells[cell.row][cell.col]
	}
	return score, nil
}

type Cell struct {
	row int
	col int
}

func around(row int, col int) iter.Seq[Cell] {
	return func(yield func(Cell) bool) {
		if row-1 >= 0 {
			if col-1 >= 0 {
				if !yield(Cell{row: row - 1, col: col - 1}) {
					return
				}
			}
			if col <= row-1 {
				if !yield(Cell{row: row - 1, col: col}) {
					return
				}
			}
		}
		if col-1 >= 0 {
			if !yield(Cell{row: row, col: col - 1}) {
				return
			}
		}
		if col+1 <= row {
			if !yield(Cell{row: row, col: col + 1}) {
				return
			}
		}
		if row+1 < 6 {
			if !yield(Cell{row: row + 1, col: col}) {
				return
			}
			if col+1 <= row+1 {
				yield(Cell{row: row + 1, col: col + 1})
			}
		}
	}
}

type Board interface {
	NextMove() int
	Play(row int, col int) (Board, error)
	At(row int, col int) (int, error)
	IsGameOver() bool
	Score() (int, error)
}

func NewBoard() Board {
	cells := make([][]int, 6)
	for i := range cells {
		cells[i] = make([]int, i+1)
	}
	return board{
		cells: cells, filled: 0,
	}
}
