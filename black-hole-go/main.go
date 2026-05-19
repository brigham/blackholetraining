package main

import "fmt"
import "math/rand"

func printBoard(b Board) {
	width := 6 * 9
	ascii := 65
	for i := 0; i < 7; i++ {
		row := i - 1

		cellTotalWidth := (i + 1) * 5

		nextRowCeilingWidth := (i + 2) * 3
		if i == 6 {
			nextRowCeilingWidth -= 6
		}
		ws((width - cellTotalWidth - nextRowCeilingWidth) / 2)
		for j := 0; j < i; j++ {
			col := j
			value, err := b.At(row, col)
			if err != nil {
				panic(err)
			}
			var text string
			if value > 0 && value < 10 {
				text = fmt.Sprintf(" %d ", value)
			} else if value == 10 || (value < 0 && value > -10) {
				text = fmt.Sprintf("%d ", value)
			} else if value == -10 {
				text = fmt.Sprintf("%d", value)
			} else { // value == 0
				text = fmt.Sprintf(" %c ", ascii)
			}
			ascii++
			if i < 6 || j > 0 {
				fmt.Printf("___/%3s\\", text)
			} else {
				fmt.Printf("/%3s\\", text)
			}
		}
		if i < 6 {
			fmt.Println("___")
		} else {
			fmt.Println()
		}
	}
	for j := 0; j < 6; j++ {
		fmt.Printf("\\___/   ")
	}
	fmt.Println()
}

func ws(offset int) {
	for i := 0; i < offset; i++ {
		fmt.Print(" ")
	}
}

func asciiToCell(ascii int) (Cell, error) {
	where := ascii - 65
	switch {
	case where == 0:
		return Cell{row: 0, col: 0}, nil
	case where <= 2:
		return Cell{row: 1, col: where - 1}, nil
	case where <= 5:
		return Cell{row: 2, col: where - 3}, nil
	case where <= 9:
		return Cell{row: 3, col: where - 6}, nil
	case where <= 14:
		return Cell{row: 4, col: where - 10}, nil
	case where <= 20:
		return Cell{row: 5, col: where - 15}, nil
	default:
		return Cell{}, OutOfBoundsError{}
	}
}

func moves(b Board) []int {
	ascii := 65
	moves := make([]int, 0, 21)
	for i := 0; i < 6; i++ {
		for j := 0; j <= i; j++ {
			value, _ := b.At(i, j)
			if value == 0 {
				moves = append(moves, ascii)
			}
			ascii++
		}
	}
	if len(moves) == 1 {
		return []int{}
	}
	return moves
}

func askPlayer() (Cell, error) {
	// Read move:
	fmt.Println("Enter your move (A-U):")
	var input string
	_, err := fmt.Scanln(&input)
	if err != nil {
		return Cell{}, err
	}
	move, err := asciiToCell(int(input[0]))
	if err != nil {
		return Cell{}, err
	}
	return move, nil
}

func randomMove(b Board) (Cell, error) {
	moves := moves(b)
	fmt.Println(moves)
	if len(moves) == 0 {
		return Cell{}, GameOverError{}
	}
	// Return a random move.
	cell, err := asciiToCell(moves[rand.Intn(len(moves))])
	if err != nil {
		return Cell{}, err
	}
	return cell, nil
}

func main() {
	board := NewBoard()
	for !board.IsGameOver() {
		printBoard(board)

		move, err := randomMove(board) // askPlayer()
		if err != nil {
			fmt.Println(err)
			continue
		}

		board, err = board.Play(move.row, move.col)
		if err != nil {
			fmt.Println(err)
		}
	}
	printBoard(board)
	score, err := board.Score()
	if err != nil {
		panic(err)
	}
	if score == 0 {
		fmt.Println("It was a tie.")
	} else if score > 0 {
		fmt.Println("1st player won by ", score, " points!")
	} else {
		fmt.Println("2nd player won by ", -score, " points!")
	}
}
