//go:build !smallgame && !wasm

package blackhole

const (
	BoardRows     = 6
	DefaultTTBits = 28 // 256M entries (~4.3GB RAM)
)
