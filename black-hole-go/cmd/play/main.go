package main

import (
	"bufio"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"strings"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

func main() {
	bookFile := flag.String("book", "", "opening book JSONL file to use for bot moves")
	flag.Parse()

	rand.Seed(time.Now().UnixNano())
	reader := bufio.NewReader(os.Stdin)
	b := blackhole.NewMutableBoard()
	var book *blackhole.OpeningBook
	if *bookFile != "" {
		var err error
		book, err = blackhole.LoadOpeningBook(*bookFile, false)
		if err != nil {
			fmt.Printf("Failed to load opening book: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("Loaded opening book: %s (%d entries)\n", *bookFile, book.Len())
	}

	fmt.Println("Welcome to Black Hole!")
	fmt.Printf("Board: %d rows, %d cells, moves %s. The last empty cell is the Black Hole.\n", blackhole.BoardRows, blackhole.CellCount, moveRange())
	fmt.Println("Score is the sum of pieces adjacent to the Black Hole.")
	fmt.Println("Positive scores favor Player 1; negative scores favor Player 2.")
	fmt.Println("")

	fmt.Print("Play as Player 1, Player 2, or watch bots? (1/2/b): ")
	choice, _ := reader.ReadString('\n')
	choice = strings.ToLower(strings.TrimSpace(choice))

	humanPlayer := 1
	botVsBot := choice == "b" || choice == "bot" || choice == "bots"
	if choice == "2" {
		humanPlayer = 2
	}

	for !b.IsGameOver() {
		blackhole.PrintBoard(b)
		fmt.Printf("\nCurrent Score: %d | Pieces Played: %d/%d\n", b.Score(), b.Filled(), blackhole.GameOverPly)

		currentPlayer := 1
		if b.Filled()%2 != 0 {
			currentPlayer = 2
		}

		var move int8
		if !botVsBot && currentPlayer == humanPlayer {
			move = getHumanMove(b, reader)
		} else {
			move = getBotMove(b, currentPlayer, book)
			fmt.Printf("Player %d bot played: %c\n", currentPlayer, 'A'+move)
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

func getBotMove(b *blackhole.MutableBoard, currentPlayer int, book *blackhole.OpeningBook) int8 {
	if entry, ok := book.Lookup(b); ok {
		fmt.Printf("Player %d bot used opening book: score %d\n", currentPlayer, entry.Score)
		return entry.BestMove
	}

	if currentPlayer == 1 && b.Filled() == 0 {
		empty := b.EmptyIndices()
		move := empty[rand.Intn(len(empty))]
		fmt.Println("Player 1 bot is choosing a random opening move.")
		return move
	}

	fmt.Printf("Player %d bot is thinking...\n", currentPlayer)
	blackhole.ClearTT()
	move, _ := blackhole.GetBestMove(b, false)
	return move
}

func getHumanMove(b *blackhole.MutableBoard, reader *bufio.Reader) int8 {
	for {
		fmt.Printf("Enter your move (%s): ", moveRange())
		input, _ := reader.ReadString('\n')
		input = strings.ToUpper(strings.TrimSpace(input))

		maxLetter := byte('A' + blackhole.CellCount - 1)
		if len(input) != 1 || input[0] < 'A' || input[0] > maxLetter {
			fmt.Printf("Invalid input. Please enter a single letter between A and %c.\n", maxLetter)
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

func moveRange() string {
	return fmt.Sprintf("A-%c", byte('A'+blackhole.CellCount-1))
}
