// The Black Hole data model now lives in the shared @brigh-am/black-hole-board
// package as the single source of truth, so the game and the blog illustrations
// stay in lockstep. This module re-exports it to keep existing imports
// (`./black_hole_game`) working unchanged.
export * from '@brigh-am/black-hole-board/game';
