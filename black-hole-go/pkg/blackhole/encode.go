package blackhole

// Neural-net input encoding for the MCTS policy/value net.
//
// This mirrors, byte for byte, the Python training observation
// black_hole_env/envs/black_hole_plane_env.py:_get_obs_v0 (obs_version 0), so a
// net trained in PyTorch produces identical outputs when its forward pass runs
// here in Go. The layout is a stack of `ObsPlanes` planes, each BoardRows x
// BoardRows (the triangular board padded into a square grid), flattened
// plane-major then row-major within a plane:
//
//	flatIndex = plane*BoardRows*BoardRows + row*BoardRows + col
//
// Planes (values are signed piece magnitudes: P1 piece k = +k, P2 piece k = -k):
//
//	0..9    P1 piece one-hot: plane p is 1 where a cell holds value (p+1)
//	10..19  P2 piece one-hot: plane p is 1 where a cell holds value -(p-9)
//	20      empty: 1 on empty in-board cells
//	21      valid: 1 on in-board (lower-triangle) cells
//	22      turn: constant 1 if P1 (positive piece) is to move, else 0
//
// Cells are laid into the grid by triangular index i -> (row, col) with
// i = row*(row+1)/2 + col, matching numpy's tril_indices(6) ordering used in
// training. Off-board cells of the square grid stay 0 in every plane.
const (
	// ObsPlanes is the channel count of the v0 encoding (net input channels).
	ObsPlanes = 23
	// ObsSize is the flattened observation length.
	ObsSize = ObsPlanes * BoardRows * BoardRows
)

// rowColOfCell returns the (row, col) of triangular cell index i.
func rowColOfCell(i int) (int, int) {
	row := 0
	for (row+1)*(row+2)/2 <= i {
		row++
	}
	col := i - row*(row+1)/2
	return row, col
}

// EncodeObsV0 fills out (length ObsSize) with the v0 observation for b. The
// caller supplies the buffer so the hot search loop can reuse one allocation.
func EncodeObsV0(b *MutableBoard, out []float32) {
	for i := range out[:ObsSize] {
		out[i] = 0
	}
	const n = BoardRows
	plane := func(p, row, col int) int { return p*n*n + row*n + col }

	cells := b.Cells()
	for i := 0; i < CellCount; i++ {
		row, col := rowColOfCell(i)
		v := int(cells[i])
		// valid plane (21): every in-board cell.
		out[plane(21, row, col)] = 1
		switch {
		case v == 0:
			out[plane(20, row, col)] = 1 // empty plane
		case v > 0 && v <= 10:
			out[plane(v-1, row, col)] = 1 // P1 one-hot (planes 0..9)
		case v < 0 && v >= -10:
			out[plane(10+(-v)-1, row, col)] = 1 // P2 one-hot (planes 10..19)
		}
	}

	// turn plane (22): constant across the whole grid.
	if b.NextMove() > 0 {
		for row := 0; row < n; row++ {
			for col := 0; col < n; col++ {
				out[plane(22, row, col)] = 1
			}
		}
	}
}
