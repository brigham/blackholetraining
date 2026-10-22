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
//
// Version 1 (EncodeObsV1, AlphaHole) is mover-relative with one extra plane:
//
//	0..9    mover's piece one-hot: plane p is 1 where the mover's piece (p+1) sits
//	10..19  opponent's piece one-hot
//	20, 21  empty, valid (as v0)
//	22      seat: constant 1 if the mover is P1, else 0 (as v0's turn plane)
//	23      next piece: constant (value of the piece the mover places next)/10
//
// Version 2 (EncodeObsV2, AlphaHole safe-piece collapsing):
//
//	0..9    mover's open piece one-hot (value 1..10, where openCount > 0)
//	10..19  opponent's open piece one-hot (value 1..10, where openCount > 0)
//	20, 21  empty, valid (as v0)
//	22      seat: constant 1 if the mover is P1, else 0
//	23      next piece: constant (value of the piece the mover places next)/10
//	24      mover safe piece: 1 on in-board cells where mover piece has openCount == 0
//	25      opponent safe piece: 1 on in-board cells where opponent piece has openCount == 0
//	26      signed open piece value: spatial plane of open piece values / 10.0
//	        (+v/10 for mover, -v/10 for opponent, 0 for empty/safe/off-board)
//	27      mover banked score: constant (mover's banked net score) / 55.0
//
// A net's encoding is told apart by its first conv's input channels.
const (
	// ObsPlanes is the channel count of the v0 encoding (net input channels).
	ObsPlanes = 23
	// ObsSize is the flattened observation length.
	ObsSize = ObsPlanes * BoardRows * BoardRows
	// ObsPlanesV1 and ObsSizeV1 are the v1 counterparts.
	ObsPlanesV1 = 24
	ObsSizeV1   = ObsPlanesV1 * BoardRows * BoardRows
	// ObsPlanesV2 and ObsSizeV2 are the v2 counterparts.
	ObsPlanesV2 = 28
	ObsSizeV2   = ObsPlanesV2 * BoardRows * BoardRows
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

// EncodeObsV1 fills out (length ObsSizeV1) with the v1 (mover-relative)
// observation for b; see the package comment above.
func EncodeObsV1(b *MutableBoard, out []float32) {
	for i := range out[:ObsSizeV1] {
		out[i] = 0
	}
	const n = BoardRows
	plane := func(p, row, col int) int { return p*n*n + row*n + col }

	next := int(b.NextMove())
	sign := 1
	if next < 0 {
		sign, next = -1, -next
	}
	cells := b.Cells()
	for i := 0; i < CellCount; i++ {
		row, col := rowColOfCell(i)
		v := sign * int(cells[i]) // mover's pieces positive
		out[plane(21, row, col)] = 1
		switch {
		case v == 0:
			out[plane(20, row, col)] = 1
		case v > 0 && v <= 10:
			out[plane(v-1, row, col)] = 1
		case v < 0 && v >= -10:
			out[plane(10+(-v)-1, row, col)] = 1
		}
	}
	for row := 0; row < n; row++ {
		for col := 0; col < n; col++ {
			if sign > 0 {
				out[plane(22, row, col)] = 1
			}
			out[plane(23, row, col)] = float32(next) / 10
		}
	}
}

// EncodeObsV2 fills out (length ObsSizeV2) with the v2 (safe-piece collapsed)
// observation for b; see the package comment above.
func EncodeObsV2(b *MutableBoard, out []float32) {
	for i := range out[:ObsSizeV2] {
		out[i] = 0
	}
	const n = BoardRows
	plane := func(p, row, col int) int { return p*n*n + row*n + col }

	next := int(b.NextMove())
	sign := 1
	if next < 0 {
		sign, next = -1, -next
	}
	cells := b.Cells()
	for i := 0; i < CellCount; i++ {
		row, col := rowColOfCell(i)
		v := sign * int(cells[i]) // mover's pieces positive
		out[plane(21, row, col)] = 1
		if v == 0 {
			out[plane(20, row, col)] = 1
			continue
		}
		if b.openCount[i] == 0 {
			if v > 0 {
				out[plane(24, row, col)] = 1 // mover safe
			} else {
				out[plane(25, row, col)] = 1 // opponent safe
			}
		} else {
			if v > 0 && v <= 10 {
				out[plane(v-1, row, col)] = 1 // mover open one-hot (0..9)
			} else if v < 0 && v >= -10 {
				out[plane(10+(-v)-1, row, col)] = 1 // opponent open one-hot (10..19)
			}
			out[plane(26, row, col)] = float32(v) / 10.0 // signed open value / 10.0
		}
	}
	banked := float32(sign*int(b.score)) / 55.0
	for row := 0; row < n; row++ {
		for col := 0; col < n; col++ {
			if sign > 0 {
				out[plane(22, row, col)] = 1
			}
			out[plane(23, row, col)] = float32(next) / 10.0
			out[plane(27, row, col)] = banked
		}
	}
}
