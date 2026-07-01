#!/usr/bin/env bash
# One turn of the AlphaZero-style self-play loop for the Black Hole net.
#
#   generate (Go)  ->  train (Python)  ->  evaluate the gap (Go)  ->  keep best
#
# The net weights live in ONE file that both languages read/write:
#   black-hole-go/pkg/blackhole/weights/aznet.bhn
# The Go tools load it at runtime via -weights (no rebuild between iterations);
# only rebuild solver6.wasm when you want the browser app to use a new net.
#
# "Simple continuous" iteration (per your choice): each iteration's net becomes
# the generator for the next. We still eval every iteration and keep a per-iter
# backup so a bad step can be rolled back by hand.
#
# Usage:  scripts/selfplay_loop.sh <iter-number> [games] [sims]
# Example: for i in $(seq 1 10); do scripts/selfplay_loop.sh $i 500 300; done
set -euo pipefail

ITER="${1:?usage: selfplay_loop.sh <iter> [games] [sims]}"
GAMES="${2:-500}"
SIMS="${3:-300}"
WORKERS="${WORKERS:-5}"

HERE="$(cd "$(dirname "$0")/.." && pwd)"        # black-hole-py
GO="$HERE/../black-hole-go"
BHN="$GO/pkg/blackhole/weights/aznet.bhn"
DATA_DIR="$HERE/export/selfplay"
mkdir -p "$DATA_DIR"
DATA="$DATA_DIR/iter${ITER}.jsonl"
PREV=$((ITER-1))
PREV_DATA="$DATA_DIR/iter${PREV}.jsonl"

echo "== iter $ITER: back up current net =="
cp "$BHN" "$DATA_DIR/aznet_iter$((ITER-1)).bhn"

echo "== iter $ITER: generate $GAMES games ($SIMS sims, $WORKERS workers) =="
( cd "$GO" && go build -o bin/selfplay ./cmd/selfplay && \
  ./bin/selfplay -weights "$BHN" -games "$GAMES" -sims "$SIMS" \
                 -workers "$WORKERS" -seed "$((1000*ITER))" -out "$DATA" )

# Replay window: train on this iteration plus the previous one, if present.
DATA_ARGS=(--data "$DATA")
[ -f "$PREV_DATA" ] && DATA_ARGS+=(--data "$PREV_DATA")

echo "== iter $ITER: train (warm-start, replay window) =="
( cd "$HERE" && UV_LINK_MODE=copy uv run python scripts/train_selfplay.py \
    "${DATA_ARGS[@]}" --init "$BHN" --out "$BHN" --epochs 6 )

echo "== iter $ITER: evaluate the ply 6-8 gap (exact-solver ground truth) =="
( cd "$GO" && go build -o bin/eval_solved ./cmd/eval_solved && \
  ./bin/eval_solved -weights "$BHN" -plies 6,7,8 -perply 30 -sims 400 )

echo "== iter $ITER done. New net at $BHN (backup of prior net in $DATA_DIR) =="
