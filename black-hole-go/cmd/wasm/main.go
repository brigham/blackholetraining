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
//	blackHoleSetBookShard(ply, shardBits, shard number, bytes Uint8Array) -> {ok: bool, error?: string}
//	    Sets the format-v3 book shard (see pkg/blackhole/book_v3.go) that
//	    lookups use. The 6-row app fetches the shard for each position first.
//
//	blackHoleSolve(cells number[]) -> {move: number, score: number}
//	    cells is a length-CellCount array of piece values indexed by triangular
//	    cell index (row*(row+1)/2 + col): 0 = empty, positive = player 1,
//	    negative = player 2. Returns the chosen cell index and its score, or
//	    {move: -1} if the position is terminal / has no legal move.
package main

import (
	"fmt"
	"math/rand"
	"strings"
	"syscall/js"
	"time"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

// book holds the optional opening book; nil means "always solve live".
var book *blackhole.OpeningBook

// bookShard is the format-v3 shard set by blackHoleSetBookShard, if any.
var bookShard *v3Shard

type v3Shard struct {
	ply, shardBits, index int
	data                  []byte
}

// lookupBook answers from the v3 shard when it covers board, else from the
// JSONL book. The entry's moves are oriented to board.
func lookupBook(board *blackhole.MutableBoard) (blackhole.BookEntry, bool) {
	if s := bookShard; s != nil && int(board.Filled()) == s.ply &&
		blackhole.BookV3ShardIndex(board.CanonicalHash(), s.shardBits) == s.index {
		return blackhole.LookupBookV3(board, s.shardBits, s.data)
	}
	if book != nil {
		return book.Lookup(board)
	}
	return blackhole.BookEntry{}, false
}

func main() {
	js.Global().Set("blackHoleLoadBook", js.FuncOf(loadBook))
	js.Global().Set("blackHoleSetBookShard", js.FuncOf(setBookShard))
	js.Global().Set("blackHoleBookHash", js.FuncOf(bookHash))
	js.Global().Set("blackHoleBookMove", js.FuncOf(bookMove))
	js.Global().Set("blackHoleBookEvaluate", js.FuncOf(bookEvaluate))
	js.Global().Set("blackHoleSolve", js.FuncOf(solve))
	js.Global().Set("blackHoleMcts", js.FuncOf(mctsMove))
	js.Global().Set("blackHoleEvaluateMoves", js.FuncOf(evaluateMoves))
	js.Global().Set("blackHoleDiagnose", js.FuncOf(diagnose))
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

func setBookShard(_ js.Value, args []js.Value) any {
	if len(args) < 4 || args[3].Type() != js.TypeObject {
		return errResult("blackHoleSetBookShard requires ply, shardBits, shard and the shard bytes")
	}
	ply, shardBits, index := args[0].Int(), args[1].Int(), args[2].Int()
	if ply < 0 || ply >= blackhole.CellCount || shardBits < 0 || shardBits > 16 || index < 0 || index >= 1<<shardBits {
		return errResult("blackHoleSetBookShard: bad ply, shardBits or shard")
	}
	data := make([]byte, args[3].Get("length").Int())
	js.CopyBytesToGo(data, args[3])
	if len(data)%blackhole.BookV3RecordBytes(ply) != 0 {
		return errResult("blackHoleSetBookShard: shard size doesn't match the ply's record size")
	}
	bookShard = &v3Shard{ply: ply, shardBits: shardBits, index: index, data: data}
	return map[string]any{"ok": true}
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
	if entry, ok := lookupBook(board); ok {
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
	if board.IsGameOver() {
		return map[string]any{"moves": []any{}, "fromBook": false}
	}
	entry, ok := lookupBook(board)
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
	if entry, ok := lookupBook(board); ok {
		return map[string]any{"move": int(entry.BestMove), "score": entry.Score, "fromBook": true}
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

// mctsMove runs the MCTS+solver search (see pkg/blackhole/mcts.go) and returns
// the chosen move. Unlike blackHoleSolve it does NOT consult the opening book:
// it is the prototype opponent that plays the opening by search and lets the
// exact solver take over near the endgame (via K).
//
//	blackHoleMcts(cells number[], opts?: {sims,k,exploration,scale,winloss,seed,net,model})
//	  -> {move: number, score: number, proven: bool}
//
// model selects the net: "aznet" (default; book-distilled), "alphahole" (the
// self-play net, searched with its tanh value map) or "alphahole2" (AlphaHole
// v2, same value map).
func mctsMove(_ js.Value, args []js.Value) any {
	if len(args) < 1 {
		return errResult("blackHoleMcts requires a cells array")
	}
	cells := args[0]
	if cells.Length() != blackhole.CellCount {
		return errResult("expected " + itoa(blackhole.CellCount) + " cells, got " + itoa(cells.Length()))
	}
	board, err := boardFromCells(cells)
	if err != nil {
		return errResult(err.Error())
	}
	if board.IsGameOver() {
		return map[string]any{"move": -1, "score": board.Score()}
	}

	cfg := blackhole.MCTSConfig{
		Simulations: 2000,
		MaxMillis:   1500, // real-time cap; a mid-game frontier solve storm can otherwise take tens of seconds
		K:           12,
		Exploration: 1.4,
		ValueScale:  10,
	}
	seed := time.Now().UnixNano() // vary play by default (fun / non-repetitive)
	useNet := true                // net-guided PUCT when weights are available
	model := "aznet"
	if len(args) > 1 && args[1].Type() == js.TypeObject {
		opts := args[1]
		if v := opts.Get("net"); v.Type() == js.TypeBoolean {
			useNet = v.Bool()
		}
		if v := opts.Get("model"); v.Type() == js.TypeString {
			model = v.String()
		}
		if model != "aznet" && model != "alphahole" && model != "alphahole2" {
			return errResult("unknown model " + model + ` (want "aznet", "alphahole" or "alphahole2")`)
		}
		if v := opts.Get("sims"); v.Type() == js.TypeNumber {
			cfg.Simulations = v.Int()
		}
		if v := opts.Get("maxMillis"); v.Type() == js.TypeNumber {
			cfg.MaxMillis = v.Int()
		}
		if v := opts.Get("k"); v.Type() == js.TypeNumber {
			cfg.K = v.Int()
		}
		if v := opts.Get("exploration"); v.Type() == js.TypeNumber {
			cfg.Exploration = v.Float()
		}
		if v := opts.Get("scale"); v.Type() == js.TypeNumber {
			cfg.ValueScale = v.Float()
		}
		if v := opts.Get("winloss"); v.Type() == js.TypeBoolean {
			cfg.UseWinLoss = v.Bool()
		}
		if v := opts.Get("seed"); v.Type() == js.TypeNumber {
			seed = int64(v.Int())
		}
	}
	cfg.Rng = rand.New(rand.NewSource(seed))
	if useNet {
		net := blackhole.DefaultNet()
		switch model {
		case "alphahole":
			net = blackhole.AlphaHoleNet()
		case "alphahole2":
			net = blackhole.AlphaHole2Net()
		}
		if model != "aznet" {
			cfg.NetValueTanh = true
			cfg.NetValueScale = blackhole.AlphaHoleValueScale
		}
		if net != nil {
			cfg.Net = net
			if cfg.Exploration == 1.4 {
				cfg.Exploration = 1.6 // a stronger default for PUCT than for plain UCT
			}
		}
	}

	res := blackhole.MCTSSearch(board, cfg)
	score := res.Value
	if res.Proven {
		score = res.ProvenValue
	}
	return map[string]any{"move": int(res.Move), "score": score, "proven": res.Proven}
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

// boardFromCells reconstructs a MutableBoard from a JS array of signed piece
// values (see blackhole.BoardFromCells).
func boardFromCells(cells js.Value) (*blackhole.MutableBoard, error) {
	if cells.Length() != blackhole.CellCount {
		return nil, blackhole.ErrInvalidCells
	}
	vals := make([]int8, blackhole.CellCount)
	for i := range vals {
		vals[i] = int8(cells.Index(i).Int())
	}
	return blackhole.BoardFromCells(vals)
}

// diagnose exposes DiagnoseMistake to JavaScript for coach review analysis.
//
//	blackHoleDiagnose(cells number[], playedMove: number, bestMove: number, loss: number) -> object
func diagnose(_ js.Value, args []js.Value) any {
	if len(args) < 4 {
		return map[string]any{"error": "blackHoleDiagnose requires cells, playedMove, bestMove, loss"}
	}
	board, err := boardFromCells(args[0])
	if err != nil {
		return map[string]any{"error": err.Error()}
	}
	played := int8(args[1].Int())
	best := int8(args[2].Int())
	loss := args[3].Int()

	d := blackhole.DiagnoseMistake(board, played, best, loss)

	res := map[string]any{
		"player":             d.Player,
		"playedIndex":        int(d.PlayedIndex),
		"playedRow":          d.PlayedRow,
		"playedCol":          d.PlayedCol,
		"bestIndex":          int(d.BestIndex),
		"bestRow":            d.BestRow,
		"bestCol":            d.BestCol,
		"loss":               d.Loss,
		"theme":              string(d.Theme),
		"headline":           d.Headline,
		"weaknessSummary":    d.WeaknessSummary,
		"alternativeSummary": d.AlternativeSummary,
	}

	if d.Threat != nil {
		res["threat"] = map[string]any{
			"row":       d.Threat.Row,
			"col":       d.Threat.Col,
			"index":     int(d.Threat.Index),
			"ownLoss":   d.Threat.OwnLoss,
			"oppLoss":   d.Threat.OppLoss,
			"netThreat": d.Threat.NetThreat,
		}
	}

	if d.PlayedEnding != nil {
		res["playedEnding"] = map[string]any{
			"holeRow":    d.PlayedEnding.HoleRow,
			"holeCol":    d.PlayedEnding.HoleCol,
			"holeIndex":  int(d.PlayedEnding.HoleIndex),
			"blueLost":   d.PlayedEnding.BlueLost,
			"orangeLost": d.PlayedEnding.OrangeLost,
		}
	}
	if d.BestEnding != nil {
		res["bestEnding"] = map[string]any{
			"holeRow":    d.BestEnding.HoleRow,
			"holeCol":    d.BestEnding.HoleCol,
			"holeIndex":  int(d.BestEnding.HoleIndex),
			"blueLost":   d.BestEnding.BlueLost,
			"orangeLost": d.BestEnding.OrangeLost,
		}
	}
	return res
}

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
