package blackhole

import "errors"

// ErrInvalidCells reports a cell array whose piece values don't form a
// consistent move sequence.
var ErrInvalidCells = errors.New("invalid cells: piece values do not form a consistent move sequence")

// BoardFromCells reconstructs a MutableBoard by replaying moves in play order,
// which is recoverable from piece values: a cell with value v was placed at ply
// 2*(|v|-1) when v>0, or 2*(|v|-1)+1 when v<0 (players alternate +1,-1,+2,-2,...).
func BoardFromCells(cells []int8) (*MutableBoard, error) {
	if len(cells) != CellCount {
		return nil, ErrInvalidCells
	}
	var order [CellCount]int8 // ply -> cell index
	for i := range order {
		order[i] = -1
	}
	filled := 0
	for idx, v := range cells {
		if v == 0 {
			continue
		}
		mag := int(v)
		if mag < 0 {
			mag = -mag
		}
		ply := 2 * (mag - 1)
		if v < 0 {
			ply++
		}
		if ply < 0 || ply >= CellCount || order[ply] != -1 {
			return nil, ErrInvalidCells
		}
		order[ply] = int8(idx)
		filled++
	}

	board := NewMutableBoard()
	for ply := 0; ply < filled; ply++ {
		if order[ply] == -1 {
			return nil, ErrInvalidCells // gap in the move sequence
		}
		board.Play(order[ply])
	}
	return board, nil
}
