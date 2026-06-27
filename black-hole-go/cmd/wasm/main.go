//go:build js && wasm

// Command wasm exposes the Black Hole solver to JavaScript via WebAssembly.
//
// Build (small 5-row board):
//
//	GOOS=js GOARCH=wasm go build -tags smallgame -o solver.wasm ./cmd/wasm
//
// It registers two functions on globalThis:
//
//	blackHoleLoadBook(jsonl string) -> {ok: bool, error?: string}
//	    Loads an opening book (JSONL text) used to answer lookups instantly.
//
//	blackHoleSolve(cells number[]) -> {move: number, score: number}
//	    cells is a length-CellCount array of piece values indexed by triangular
//	    cell index (row*(row+1)/2 + col): 0 = empty, positive = player 1,
//	    negative = player 2. Returns the chosen cell index and its score, or
//	    {move: -1} if the position is terminal / has no legal move.
package main

import (
	"fmt"
	"strings"
	"syscall/js"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

// book holds the optional opening book; nil means "always solve live".
var book *blackhole.OpeningBook

func main() {
	js.Global().Set("blackHoleLoadBook", js.FuncOf(loadBook))
	js.Global().Set("blackHoleBookHash", js.FuncOf(bookHash))
	js.Global().Set("blackHoleBookMove", js.FuncOf(bookMove))
	js.Global().Set("blackHoleBookEvaluate", js.FuncOf(bookEvaluate))
	js.Global().Set("blackHoleSolve", js.FuncOf(solve))
	js.Global().Set("blackHoleEvaluateMoves", js.FuncOf(evaluateMoves))
	// Keep the Go runtime alive so the exported functions stay callable.
	select {}
}

func loadBook(_ js.Value, args []js.Value) any {
	if len(args) < 1 {
		return errResult("blackHoleLoadBook requires the book JSONL text")
	}
	b, err := blackhole.LoadOpeningBookFromReader(strings.NewReader(args[0].String()), false)
	if err != nil {
		return errResult(err.Error())
	}
	book = b
	return map[string]any{"ok": true, "entries": book.Len()}
}

func bookHash(_ js.Value, args []js.Value) any {
	if len(args) < 1 {
		return map[string]any{"error": "blackHoleBookHash requires a cells array"}
	}
	cells := args[0]
	n := cells.Length()
	if n != blackhole.CellCount {
		return map[string]any{"error": "expected " + itoa(blackhole.CellCount) + " cells, got " + itoa(n)}
	}

	board, err := boardFromCells(cells)
	if err != nil {
		return map[string]any{"error": err.Error()}
	}
	return map[string]any{"hash": fmt.Sprintf("%016x", board.CanonicalHash())}
}

func bookMove(_ js.Value, args []js.Value) any {
	if len(args) < 1 {
		return errResult("blackHoleBookMove requires a cells array")
	}
	cells := args[0]
	n := cells.Length()
	if n != blackhole.CellCount {
		return errResult("expected " + itoa(blackhole.CellCount) + " cells, got " + itoa(n))
	}

	board, err := boardFromCells(cells)
	if err != nil {
		return errResult(err.Error())
	}
	if board.IsGameOver() {
		return map[string]any{"move": -1, "score": board.Score(), "fromBook": false}
	}
	if book == nil {
		return map[string]any{"move": -1, "fromBook": false}
	}
	if entry, ok := book.Lookup(board); ok {
		return map[string]any{"move": int(entry.BestMove), "score": entry.Score, "fromBook": true}
	}
	return map[string]any{"move": -1, "fromBook": false}
}

// bookEvaluate returns the per-move perfect-play scores stored in the opening
// book for the given position, for the W/D/L hint overlay. Unlike
// evaluateMoves it never solves live: it answers only from the book, so it is
// instant but applies only to positions the book covers (within its ply range).
//
//	blackHoleBookEvaluate(cells number[]) -> {moves: [{move, score}], fromBook}
//
// Move indices in the result are oriented to the given board (Lookup undoes the
// canonical-hash symmetry); scores are P1-positive. On a book miss it returns
// {moves: [], fromBook: false}.
func bookEvaluate(_ js.Value, args []js.Value) any {
	if len(args) < 1 {
		return map[string]any{"moves": []any{}, "fromBook": false, "error": "blackHoleBookEvaluate requires a cells array"}
	}
	cells := args[0]
	n := cells.Length()
	if n != blackhole.CellCount {
		return map[string]any{"moves": []any{}, "fromBook": false, "error": "expected " + itoa(blackhole.CellCount) + " cells, got " + itoa(n)}
	}

	board, err := boardFromCells(cells)
	if err != nil {
		return map[string]any{"moves": []any{}, "fromBook": false, "error": err.Error()}
	}
	if book == nil || board.IsGameOver() {
		return map[string]any{"moves": []any{}, "fromBook": false}
	}
	entry, ok := book.Lookup(board)
	if !ok {
		return map[string]any{"moves": []any{}, "fromBook": false}
	}
	moves := make([]any, len(entry.Moves))
	for i, ms := range entry.Moves {
		moves[i] = map[string]any{"move": int(ms.Move), "score": ms.Score}
	}
	return map[string]any{"moves": moves, "fromBook": true}
}

func solve(_ js.Value, args []js.Value) any {
	if len(args) < 1 {
		return errResult("blackHoleSolve requires a cells array")
	}
	cells := args[0]
	n := cells.Length()
	if n != blackhole.CellCount {
		return errResult("expected " + itoa(blackhole.CellCount) + " cells, got " + itoa(n))
	}

	board, err := boardFromCells(cells)
	if err != nil {
		return errResult(err.Error())
	}
	if board.IsGameOver() {
		return map[string]any{"move": -1, "score": board.Score()}
	}

	// Book lookup first; Lookup re-orients BestMove to this board's orientation.
	if book != nil {
		if entry, ok := book.Lookup(board); ok {
			return map[string]any{"move": int(entry.BestMove), "score": entry.Score, "fromBook": true}
		}
	}

	var limits blackhole.SearchLimits
	if len(args) > 1 && args[1].Type() == js.TypeObject {
		opts := args[1]
		if wVal := opts.Get("winSeconds"); wVal.Type() == js.TypeNumber {
			limits.WinSeconds = wVal.Float()
		}
		if dVal := opts.Get("drawSeconds"); dVal.Type() == js.TypeNumber {
			limits.DrawSeconds = dVal.Float()
		}
		if lVal := opts.Get("limitSeconds"); lVal.Type() == js.TypeNumber {
			limits.LimitSeconds = lVal.Float()
		}
	}

	move, score, limitAborted, earlyCutoff := blackhole.GetBestMoveWithLimits(board, false, limits)
	return map[string]any{"move": int(move), "score": score, "limitAborted": limitAborted, "earlyCutoff": earlyCutoff}
}

// evaluateMoves returns the exact perfect-play score of every legal move from
// the given position, for the per-cell W/D/L hint overlay. It always solves
// live (no opening-book shortcut): the UI only requests hints late enough in
// the game that the book wouldn't apply.
//
//	blackHoleEvaluateMoves(cells number[]) -> {moves: [{move, score}]}
func evaluateMoves(_ js.Value, args []js.Value) any {
	if len(args) < 1 {
		return errResult("blackHoleEvaluateMoves requires a cells array")
	}
	cells := args[0]
	n := cells.Length()
	if n != blackhole.CellCount {
		return errResult("expected " + itoa(blackhole.CellCount) + " cells, got " + itoa(n))
	}

	board, err := boardFromCells(cells)
	if err != nil {
		return errResult(err.Error())
	}
	if board.IsGameOver() {
		return map[string]any{"moves": []any{}}
	}

	scored := blackhole.EvaluateMoves(board, false)
	moves := make([]any, len(scored))
	for i, ms := range scored {
		moves[i] = map[string]any{"move": int(ms.Move), "score": ms.Score}
	}
	return map[string]any{"moves": moves}
}

// boardFromCells reconstructs a MutableBoard by replaying moves in play order,
// which is recoverable from piece values: a cell with value v was placed at ply
// 2*(|v|-1) when v>0, or 2*(|v|-1)+1 when v<0 (players alternate +1,-1,+2,-2,...).
func boardFromCells(cells js.Value) (*blackhole.MutableBoard, error) {
	order := make([]int8, blackhole.CellCount) // ply -> cell index
	for i := range order {
		order[i] = -1
	}
	filled := 0
	for idx := 0; idx < blackhole.CellCount; idx++ {
		v := cells.Index(idx).Int()
		if v == 0 {
			continue
		}
		mag := v
		if mag < 0 {
			mag = -mag
		}
		ply := 2 * (mag - 1)
		if v < 0 {
			ply++
		}
		if ply < 0 || ply >= blackhole.CellCount || order[ply] != -1 {
			return nil, errInvalidCells
		}
		order[ply] = int8(idx)
		filled++
	}

	board := blackhole.NewMutableBoard()
	for ply := 0; ply < filled; ply++ {
		if order[ply] == -1 {
			return nil, errInvalidCells // gap in the move sequence
		}
		board.Play(order[ply])
	}
	return board, nil
}

var errInvalidCells = &boardError{"invalid cells: piece values do not form a consistent move sequence"}

type boardError struct{ msg string }

func (e *boardError) Error() string { return e.msg }

func errResult(msg string) map[string]any {
	return map[string]any{"move": -1, "error": msg}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
