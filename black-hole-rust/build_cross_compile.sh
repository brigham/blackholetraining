#!/bin/bash
set -e

# Navigate to the script's directory to ensure relative paths work
cd "$(dirname "$0")"

echo "=== Cross-compiling solve_v4 Rust binary for Linux (amd64) ==="
RUSTFLAGS="-C target-cpu=x86-64-v3" cargo build --release --target x86_64-unknown-linux-musl

echo "=== Cross-compilation successful! Target binary: target/x86_64-unknown-linux-musl/release/black-hole-rust ==="
