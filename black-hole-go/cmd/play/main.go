package main

import (
	"bufio"
	"fmt"
	"os"
	"strings"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	reader := bufio.NewReader(os.Stdin)
	b := blackhole.NewMutableBoard()

	fmt.Println("Welcome to Black Hole!")
	fmt.Println("The board is a triangle of 21 cells. The last empty cell is the 'Black Hole'.")
	fmt.Println("Your score is the sum of your pieces adjacent to the Black Hole.")
	fmt.Println("Wait... actually, the rules say: score = sum(pieces adjacent to hole).")
	fmt.Println("So negative score favors Player 2, positive favors Player 1.")
	fmt.Println("")

	fmt.Print("Play as Player 1 or 2? (1/2): ")
	choice, _ := reader.ReadString('\n')
	choice = strings.TrimSpace(choice)
	
	humanPlayer := 1
	if choice == "2" {
		humanPlayer = 2
	}

	for !b.IsGameOver() {
		blackhole.PrintBoard(b)
		fmt.Printf("\nCurrent Score: %d | Pieces Played: %d\n", b.Score(), b.Filled())

		currentPlayer := 1
		if b.Filled()%2 != 0 {
			currentPlayer = 2
		}

		var move int8
		if currentPlayer == humanPlayer {
			move = getHumanMove(b, reader)
		} else {
			fmt.Println("Bot is thinking...")
			blackhole.ClearTT() // Ensure bot thinks fresh for current state
			move, _ = blackhole.GetBestMove(b, false) // Use full scoring for smarter play
			fmt.Printf("Bot played: %c\n", 'A'+move)
		}

		b.Play(move)
	}

	blackhole.PrintBoard(b)
	finalScore := b.Score()
	fmt.Printf("\nGAME OVER!\nFinal Score: %d\n", finalScore)

	if finalScore == 0 {
		fmt.Println("It's a DRAW!")
	} else if finalScore > 0 {
		fmt.Printf("Player 1 WINS by %d points!\n", finalScore)
	} else {
		fmt.Printf("Player 2 WINS by %d points!\n", -finalScore)
	}
}

func getHumanMove(b *blackhole.MutableBoard, reader *bufio.Reader) int8 {
	for {
		fmt.Print("Enter your move (A-U): ")
		input, _ := reader.ReadString('\n')
		input = strings.ToUpper(strings.TrimSpace(input))

		if len(input) != 1 || input[0] < 'A' || input[0] > 'U' {
			fmt.Println("Invalid input. Please enter a single letter between A and U.")
			continue
		}

		move := int8(input[0] - 'A')
		
		// Check if cell is empty
		isEmpty := false
		for _, idx := range b.EmptyIndices() {
			if idx == move {
				isEmpty = true
				break
			}
		}

		if !isEmpty {
			fmt.Println("That cell is already occupied! Try again.")
			continue
		}

		return move
	}
}
