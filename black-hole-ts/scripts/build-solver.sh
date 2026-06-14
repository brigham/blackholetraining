#!/usr/bin/env bash
# Build the Black Hole solvers to WebAssembly and copy them (plus Go's JS glue
# and the opening book) into public/ for the PWA to load. Two binaries are
# produced: solver.wasm (5-row, smallgame, used by the AI and hints) and
# solver6.wasm (6-row, used only for the per-cell hint overlay).
#
# Usage:
#   npm run build:solver            # rebuild solver.wasm + wasm_exec.js
#   npm run build:solver -- --book  # also regenerate the depth-4 opening book
set -euo pipefail

GO_REPO="${GO_REPO:-../black-hole-go}"
PUBLIC_DIR="$(cd "$(dirname "$0")/.." && pwd)/public"
BOOK_DEPTH="${BOOK_DEPTH:-4}"

cd "$GO_REPO"

echo "Building solver.wasm (smallgame, 5-row)..."
GOOS=js GOARCH=wasm go build -tags smallgame -o "$PUBLIC_DIR/solver.wasm" ./cmd/wasm

echo "Building solver6.wasm (6-row)..."
GOOS=js GOARCH=wasm go build -o "$PUBLIC_DIR/solver6.wasm" ./cmd/wasm

echo "Copying wasm_exec.js..."
WASM_EXEC="$(go env GOROOT)/lib/wasm/wasm_exec.js"
[ -f "$WASM_EXEC" ] || WASM_EXEC="$(go env GOROOT)/misc/wasm/wasm_exec.js"
cp "$WASM_EXEC" "$PUBLIC_DIR/wasm_exec.js"

if [ "${1:-}" = "--book" ]; then
  echo "Generating depth-$BOOK_DEPTH opening book (this can take a couple of minutes)..."
  TMP_BOOK="$(mktemp -t smallgame_book.XXXXXX.jsonl)"
  GOFLAGS=-tags=smallgame go run ./cmd/solve_v3 \
    -book "$TMP_BOOK" -book-depth "$BOOK_DEPTH" \
    -status "" -tt "$(mktemp -t tt_small.XXXXXX.bin)" -tt-shards ""
  cp "$TMP_BOOK" "$PUBLIC_DIR/smallgame_book.jsonl"
fi

echo "Done. Artifacts in $PUBLIC_DIR:"
ls -la "$PUBLIC_DIR/solver.wasm" "$PUBLIC_DIR/solver6.wasm" "$PUBLIC_DIR/wasm_exec.js" "$PUBLIC_DIR/smallgame_book.jsonl" 2>/dev/null || true
