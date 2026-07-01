#!/bin/bash
set -e

# Navigate to the script's directory to ensure relative paths work
cd "$(dirname "$0")"

echo "=== Cross-compiling solve_v4 Rust binary and library for Linux (amd64) ==="
RUSTFLAGS="-C target-cpu=x86-64-v3" cargo build --release --target x86_64-unknown-linux-musl

echo "=== Copying output files to bin/ ==="
cp target/x86_64-unknown-linux-musl/release/black-hole-rust bin/solve_v4_linux_x86_64
cp target/x86_64-unknown-linux-musl/release/libblack_hole_solver.so bin/libblack_hole_solver_linux_x86_64.so

echo "=== Cross-compilation successful! ==="
