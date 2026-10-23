package blackhole

import (
	"fmt"
	"strings"
)

// CoachTheme categorizes the strategic or tactical nature of a move.
type CoachTheme string

const (
	ThemeWrongHoleSelection CoachTheme = "Wrong Hole Selection"
	ThemeGiftedImmunity     CoachTheme = "Gifted Immunity"
	ThemeMissedLockIn       CoachTheme = "Missed Lock-in"
	ThemeMissedDisarm       CoachTheme = "Missed Disarm"
	ThemeFedTheHole         CoachTheme = "Fed the Hole"
	ThemeDestroyedFriendly  CoachTheme = "Destroyed Friendly Hole"
	ThemeOverexposure       CoachTheme = "Overexposed High Piece"
	ThemeMarginLoss         CoachTheme = "Suboptimal Placement"
	ThemeOptimal            CoachTheme = "Optimal Play"
)

// PieceDetail represents a piece on the board.
type PieceDetail struct {
	Row   int  `json:"row"`
	Col   int  `json:"col"`
	Index int8 `json:"index"`
	Value int  `json:"value"`
}

// ThreatCellDetails represents an empty cell's gravitational threat.
type ThreatCellDetails struct {
	Row       int  `json:"row"`
	Col       int  `json:"col"`
	Index     int8 `json:"index"`
	OwnLoss   int  `json:"ownLoss"`
	OppLoss   int  `json:"oppLoss"`
	NetThreat int  `json:"netThreat"` // OwnLoss - OppLoss (higher is worse for current player)
}

// EndingOutcome describes the final black hole and swallowed pieces.
type EndingOutcome struct {
	HoleRow         int           `json:"holeRow"`
	HoleCol         int           `json:"holeCol"`
	HoleIndex       int8          `json:"holeIndex"`
	SwallowedBlue   []PieceDetail `json:"swallowedBlue"`
	SwallowedOrange []PieceDetail `json:"swallowedOrange"`
	BlueLost        int           `json:"blueLost"`
	OrangeLost      int           `json:"orangeLost"`
}

// CoachDiagnosis contains human-understandable explanations of why a move was suboptimal.
type CoachDiagnosis struct {
	Player             int                 `json:"player"` // 1 = Blue, 2 = Orange
	PlayedIndex        int8                `json:"playedIndex"`
	PlayedRow          int                 `json:"playedRow"`
	PlayedCol          int                 `json:"playedCol"`
	BestIndex          int8                `json:"bestIndex"`
	BestRow            int                 `json:"bestRow"`
	BestCol            int                 `json:"bestCol"`
	Loss               int                 `json:"loss"`
	Theme              CoachTheme          `json:"theme"`
	Headline           string              `json:"headline"`
	WeaknessSummary    string              `json:"weaknessSummary"`
	AlternativeSummary string              `json:"alternativeSummary"`
	Threat             *ThreatCellDetails  `json:"threat,omitempty"`
	GiftedImmunity     []PieceDetail       `json:"giftedImmunity,omitempty"`
	SecuredByBest      []PieceDetail       `json:"securedByBest,omitempty"`
	PlayedEnding       *EndingOutcome      `json:"playedEnding,omitempty"`
	BestEnding         *EndingOutcome      `json:"bestEnding,omitempty"`
}

// Helper to format a list of piece magnitudes
func formatPieceList(pieces []PieceDetail) string {
	if len(pieces) == 0 {
		return "none"
	}
	parts := make([]string, len(pieces))
	for i, p := range pieces {
		val := p.Value
		if val < 0 {
			val = -val
		}
		parts[i] = fmt.Sprintf("%d", val)
	}
	return strings.Join(parts, ", ")
}

// EvaluateThreats inspects every empty cell on board and computes the threat for player.
// player: 1 (Blue / positive values) or 2 (Orange / negative values).
func EvaluateThreats(b *MutableBoard, player int) []ThreatCellDetails {
	cells := b.Cells()
	empty := b.EmptyIndices()
	threats := make([]ThreatCellDetails, len(empty))

	for i, idx := range empty {
		row, col := rowColOfCell(int(idx))
		ownLoss := 0
		oppLoss := 0

		for n := int8(0); n < neighborCounts[idx]; n++ {
			nIdx := neighbors[idx][n]
			val := int(cells[nIdx])
			if val == 0 {
				continue
			}
			if (player == 1 && val > 0) || (player == 2 && val < 0) {
				if val < 0 {
					ownLoss += -val
				} else {
					ownLoss += val
				}
			} else {
				if val < 0 {
					oppLoss += -val
				} else {
					oppLoss += val
				}
			}
		}

		threats[i] = ThreatCellDetails{
			Row:       row,
			Col:       col,
			Index:     idx,
			OwnLoss:   ownLoss,
			OppLoss:   oppLoss,
			NetThreat: ownLoss - oppLoss,
		}
	}
	return threats
}

// PiecesLockedIn returns the pieces that become newly safe after playing move idx on board.
func PiecesLockedIn(b *MutableBoard, idx int8) []PieceDetail {
	var locked []PieceDetail
	b.Play(idx)
	cells := b.Cells()
	for n := int8(0); n < neighborCounts[idx]; n++ {
		nIdx := neighbors[idx][n]
		if b.openCount[nIdx] == 0 && cells[nIdx] != 0 {
			r, c := rowColOfCell(int(nIdx))
			locked = append(locked, PieceDetail{
				Row:   r,
				Col:   c,
				Index: nIdx,
				Value: int(cells[nIdx]),
			})
		}
	}
	if b.openCount[idx] == 0 && cells[idx] != 0 {
		r, c := rowColOfCell(int(idx))
		locked = append(locked, PieceDetail{
			Row:   r,
			Col:   c,
			Index: idx,
			Value: int(cells[idx]),
		})
	}
	b.Undo()
	return locked
}

// ComputeTerminalEnding computes the outcome if board is at GameOverPly.
func ComputeTerminalEnding(b *MutableBoard) *EndingOutcome {
	if !b.IsGameOver() {
		return nil
	}
	empty := b.EmptyIndices()
	if len(empty) == 0 {
		return nil
	}
	holeIdx := empty[0]
	holeRow, holeCol := rowColOfCell(int(holeIdx))

	cells := b.Cells()
	var blue []PieceDetail
	var orange []PieceDetail
	blueLost := 0
	orangeLost := 0

	for n := int8(0); n < neighborCounts[holeIdx]; n++ {
		nIdx := neighbors[holeIdx][n]
		val := int(cells[nIdx])
		if val > 0 {
			r, c := rowColOfCell(int(nIdx))
			blue = append(blue, PieceDetail{Row: r, Col: c, Index: nIdx, Value: val})
			blueLost += val
		} else if val < 0 {
			r, c := rowColOfCell(int(nIdx))
			orange = append(orange, PieceDetail{Row: r, Col: c, Index: nIdx, Value: val})
			orangeLost += -val
		}
	}

	return &EndingOutcome{
		HoleRow:         holeRow,
		HoleCol:         holeCol,
		HoleIndex:       holeIdx,
		SwallowedBlue:   blue,
		SwallowedOrange: orange,
		BlueLost:        blueLost,
		OrangeLost:      orangeLost,
	}
}

// DiagnoseMistake analyzes why playedIdx was inferior to bestIdx on board.
func DiagnoseMistake(b *MutableBoard, playedIdx int8, bestIdx int8, loss int) CoachDiagnosis {
	player := 1
	if b.NextMove() < 0 {
		player = 2
	}
	playerName := "Blue"
	oppName := "Orange"
	if player == 2 {
		playerName = "Orange"
		oppName = "Blue"
	}

	pRow, pCol := rowColOfCell(int(playedIdx))
	bRow, bCol := rowColOfCell(int(bestIdx))

	diag := CoachDiagnosis{
		Player:      player,
		PlayedIndex: playedIdx,
		PlayedRow:   pRow,
		PlayedCol:   pCol,
		BestIndex:   bestIdx,
		BestRow:     bRow,
		BestCol:     bCol,
		Loss:        loss,
	}

	if loss == 0 || playedIdx == bestIdx {
		diag.Theme = ThemeOptimal
		diag.Headline = "Optimal choice"
		diag.WeaknessSummary = fmt.Sprintf("%s made a verified best move.", playerName)
		diag.AlternativeSummary = "Maintains the strongest theoretical outcome."
		return diag
	}

	// 1. Check Endgame (2 empty spaces left, ply == GameOverPly - 1)
	empty := b.EmptyIndices()
	if len(empty) == 2 {
		diag.Theme = ThemeWrongHoleSelection
		diag.Headline = "Chose the deadlier black hole"

		// Playing playedIdx leaves the other cell as the black hole
		otherPlayedHole := empty[0]
		if otherPlayedHole == playedIdx {
			otherPlayedHole = empty[1]
		}
		// Playing bestIdx leaves the other cell as the black hole
		otherBestHole := empty[0]
		if otherBestHole == bestIdx {
			otherBestHole = empty[1]
		}

		b.Play(playedIdx)
		playedEnding := ComputeTerminalEnding(b)
		b.Undo()

		b.Play(bestIdx)
		bestEnding := ComputeTerminalEnding(b)
		b.Undo()

		diag.PlayedEnding = playedEnding
		diag.BestEnding = bestEnding

		playedHoleR, playedHoleC := rowColOfCell(int(otherPlayedHole))
		bestHoleR, bestHoleC := rowColOfCell(int(otherBestHole))

		diag.WeaknessSummary = fmt.Sprintf(
			"Placing in row %d, space %d forces row %d, space %d to become the black hole.",
			pRow+1, pCol+1, playedHoleR+1, playedHoleC+1,
		)
		diag.AlternativeSummary = fmt.Sprintf(
			"Placing in row %d, space %d would have left row %d, space %d as the black hole instead.",
			bRow+1, bCol+1, bestHoleR+1, bestHoleC+1,
		)
		return diag
	}

	// 2. Check Gifted Immunity (did playedIdx make opponent pieces safe?)
	playedLocked := PiecesLockedIn(b, playedIdx)
	var oppLocked []PieceDetail
	for _, p := range playedLocked {
		if (player == 1 && p.Value < 0) || (player == 2 && p.Value > 0) {
			oppLocked = append(oppLocked, p)
		}
	}
	diag.GiftedImmunity = oppLocked

	// Did bestIdx secure own pieces?
	bestLocked := PiecesLockedIn(b, bestIdx)
	var ownSecuredByBest []PieceDetail
	for _, p := range bestLocked {
		if (player == 1 && p.Value > 0) || (player == 2 && p.Value < 0) {
			ownSecuredByBest = append(ownSecuredByBest, p)
		}
	}
	diag.SecuredByBest = ownSecuredByBest

	// Find the most dangerous threat cell among empty cells before the move
	threats := EvaluateThreats(b, player)
	var worstThreat *ThreatCellDetails
	for i := range threats {
		t := &threats[i]
		if worstThreat == nil || t.NetThreat > worstThreat.NetThreat {
			worstThreat = t
		}
	}
	diag.Threat = worstThreat

	// 3. Evaluate Tactical Themes

	// Theme: Gifted Immunity (especially if opponent piece was value >= 4)
	if len(oppLocked) > 0 {
		highestOpp := 0
		for _, p := range oppLocked {
			v := p.Value
			if v < 0 {
				v = -v
			}
			if v > highestOpp {
				highestOpp = v
			}
		}
		if highestOpp >= 4 {
			diag.Theme = ThemeGiftedImmunity
			diag.Headline = fmt.Sprintf("Shielded %s's %d", oppName, highestOpp)
			diag.WeaknessSummary = fmt.Sprintf(
				"Filling the space adjacent to %s's %d completely surrounded it, making it permanently safe from the black hole.",
				oppName, highestOpp,
			)
			if len(ownSecuredByBest) > 0 {
				diag.AlternativeSummary = fmt.Sprintf(
					"Playing in row %d, space %d would have kept %s's piece vulnerable while securing your own points.",
					bRow+1, bCol+1, oppName,
				)
			} else {
				diag.AlternativeSummary = fmt.Sprintf(
					"Playing in row %d, space %d would have left %s's %d open to being swallowed.",
					bRow+1, bCol+1, oppName, highestOpp,
				)
			}
			return diag
		}
	}

	// Theme: Missed Lock-in (best move secured own piece >= 4, played move didn't)
	if len(ownSecuredByBest) > 0 {
		highestOwn := 0
		for _, p := range ownSecuredByBest {
			v := p.Value
			if v < 0 {
				v = -v
			}
			if v > highestOwn {
				highestOwn = v
			}
		}
		if highestOwn >= 4 {
			diag.Theme = ThemeMissedLockIn
			diag.Headline = fmt.Sprintf("Missed securing your %d", highestOwn)
			diag.WeaknessSummary = fmt.Sprintf(
				"Left your %d with open neighbors, leaving it vulnerable to being sucked into the black hole.",
				highestOwn,
			)
			diag.AlternativeSummary = fmt.Sprintf(
				"Playing in row %d, space %d immediately surrounds your %d and locks in its points.",
				bRow+1, bCol+1, highestOwn,
			)
			return diag
		}
	}

	// Theme: Missed Disarm (best move directly occupied the worst threat cell)
	if worstThreat != nil && bestIdx == worstThreat.Index && worstThreat.NetThreat >= 5 {
		diag.Theme = ThemeMissedDisarm
		diag.Headline = fmt.Sprintf("Failed to disarm the trap at row %d, space %d", worstThreat.Row+1, worstThreat.Col+1)
		diag.WeaknessSummary = fmt.Sprintf(
			"Leaving row %d, space %d open threatens to swallow %d of your points while only taking %d from %s.",
			worstThreat.Row+1, worstThreat.Col+1, worstThreat.OwnLoss, worstThreat.OppLoss, oppName,
		)
		diag.AlternativeSummary = fmt.Sprintf(
			"Playing in row %d, space %d occupies the danger zone directly, disarming %s's preferred black hole.",
			bRow+1, bCol+1, oppName,
		)
		return diag
	}

	// Theme: Fed the Hole (played move placed piece adjacent to the worst threat cell)
	if worstThreat != nil && worstThreat.NetThreat >= 4 {
		isAdjacentToThreat := false
		for n := int8(0); n < neighborCounts[worstThreat.Index]; n++ {
			if neighbors[worstThreat.Index][n] == playedIdx {
				isAdjacentToThreat = true
				break
			}
		}
		currPieceVal := int(b.NextMove())
		if currPieceVal < 0 {
			currPieceVal = -currPieceVal
		}
		if isAdjacentToThreat && currPieceVal >= 5 {
			diag.Theme = ThemeFedTheHole
			diag.Headline = fmt.Sprintf("Fed your %d into the gravity of space (%d, %d)", currPieceVal, worstThreat.Row+1, worstThreat.Col+1)
			diag.WeaknessSummary = fmt.Sprintf(
				"Placing your %d next to the dangerous open space at row %d, space %d increases %s's incentive to leave it as the black hole.",
				currPieceVal, worstThreat.Row+1, worstThreat.Col+1, oppName,
			)
			diag.AlternativeSummary = fmt.Sprintf(
				"Playing in row %d, space %d keeps your high-numbered piece away from active sinkholes.",
				bRow+1, bCol+1,
			)
			return diag
		}
	}

	// Theme: Destroyed Friendly Hole (played move occupied an empty cell where opponent would have lost heavily)
	for _, t := range threats {
		if t.Index == playedIdx && t.OppLoss-t.OwnLoss >= 6 {
			diag.Theme = ThemeDestroyedFriendly
			diag.Headline = "Filled your best potential black hole"
			diag.WeaknessSummary = fmt.Sprintf(
				"Row %d, space %d was poised to swallow %d points from %s. Filling it relieved %s of that pressure.",
				pRow+1, pCol+1, t.OppLoss, oppName, oppName,
			)
			diag.AlternativeSummary = fmt.Sprintf(
				"Playing in row %d, space %d would have kept that hole open as a winning threat against %s.",
				bRow+1, bCol+1, oppName,
			)
			return diag
		}
	}

	// Theme: High-gravity Overexposure
	currPieceVal := int(b.NextMove())
	if currPieceVal < 0 {
		currPieceVal = -currPieceVal
	}
	if neighborCounts[playedIdx] >= 5 && b.openCount[playedIdx] >= 4 && currPieceVal >= 5 {
		diag.Theme = ThemeOverexposure
		diag.Headline = "Overexposed high piece in the center"
		diag.WeaknessSummary = fmt.Sprintf(
			"Placing your %d in row %d, space %d leaves it surrounded by %d empty spaces, vulnerable from multiple angles.",
			currPieceVal, pRow+1, pCol+1, b.openCount[playedIdx],
		)
		diag.AlternativeSummary = fmt.Sprintf(
			"Playing in row %d, space %d offers more defensive coverage.",
			bRow+1, bCol+1,
		)
		return diag
	}

	// Default fallback: Suboptimal placement
	diag.Theme = ThemeMarginLoss
	diag.Headline = fmt.Sprintf("Gave up %d %s of final margin", loss, func() string {
		if loss == 1 {
			return "point"
		}
		return "points"
	}())
	diag.WeaknessSummary = fmt.Sprintf(
		"Placing in row %d, space %d weakens your endgame flexibility compared to the optimal line.",
		pRow+1, pCol+1,
	)
	diag.AlternativeSummary = fmt.Sprintf(
		"Playing in row %d, space %d maintains a stronger board balance.",
		bRow+1, bCol+1,
	)
	return diag
}
