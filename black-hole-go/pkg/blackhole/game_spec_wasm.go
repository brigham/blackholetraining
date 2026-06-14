//go:build !smallgame && wasm

package blackhole

// The 6-row board in the browser. Identical to game_spec.go except for a much
// smaller transposition table: the native build's 28-bit TT (~2GB) cannot be
// allocated in WebAssembly, and the hint solver only searches shallow late-game
// positions, so a 24-bit TT (16.7M entries, ~134MB) is ample.
const (
	BoardRows     = 6
	DefaultTTBits = 24
)
