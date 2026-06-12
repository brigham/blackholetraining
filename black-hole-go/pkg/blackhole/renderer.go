package blackhole

import (
	"fmt"
	"strings"
)

// RenderBoard returns an ASCII representation of the board.
func RenderBoard(b interface {
	At(row, col int) (int, error)
}) string {
	var sb strings.Builder
	width := BoardRows * 9
	asc := 65

	for i := 0; i <= BoardRows; i++ {
		if i == 0 {
			sb.WriteString(strings.Repeat(" ", (width-5)/2))
			sb.WriteString("┌───┐\n")
			continue
		}
		row := i - 1

		sb.WriteString(strings.Repeat(" ", (width-(i*4+1))/2))
		for j := 0; j < i; j++ {
			col := j
			value, _ := b.At(row, col)
			var text string
			if value == 0 {
				text = fmt.Sprintf(" %c ", rune(asc))
			} else if value > 0 && value < 10 {
				text = fmt.Sprintf(" %d ", value)
			} else if value == 10 || (value < 0 && value > -10) {
				text = fmt.Sprintf("%d ", value)
			} else {
				text = fmt.Sprintf("%d", value)
			}
			asc++
			sb.WriteString(fmt.Sprintf("│%s", text))
		}
		sb.WriteString("│\n")

		if i < BoardRows {
			sb.WriteString(strings.Repeat(" ", (width-((i+1)*4+1))/2))
		} else {
			sb.WriteString(strings.Repeat(" ", (width-(i*4+1))/2))
		}

		for j := 0; j < i+1 && i < BoardRows; j++ {
			sb.WriteString("┌─┴─")
		}
		if i == BoardRows {
			for j := 0; j < BoardRows; j++ {
				if j == 0 {
					sb.WriteString("└───")
				} else {
					sb.WriteString("┴───")
				}
			}
		}

		if i < BoardRows {
			sb.WriteString("┐\n")
		} else {
			sb.WriteString("┘\n")
		}
	}
	return sb.String()
}

// PrintBoard prints the board to standard output.
func PrintBoard(b interface {
	At(row, col int) (int, error)
}) {
	fmt.Print(RenderBoard(b))
}
