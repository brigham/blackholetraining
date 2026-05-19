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
	width := 6 * 9
	asc := 65
	
	for i := 0; i < 7; i++ {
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
		
		if i < 6 {
			sb.WriteString(strings.Repeat(" ", (width-((i+1)*4+1))/2))
		} else {
			sb.WriteString(strings.Repeat(" ", (width-(i*4+1))/2))
		}
		
		for j := 0; j < i+1 && i < 6; j++ {
			sb.WriteString("┌─┴─")
		}
		if i == 6 {
			for j := 0; j < 6; j++ {
				if j == 0 {
					sb.WriteString("└───")
				} else {
					sb.WriteString("┴───")
				}
			}
		}

		if i < 6 {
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
