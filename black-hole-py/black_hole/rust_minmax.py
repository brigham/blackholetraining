import ctypes
import json
import os
import platform
import random
import subprocess
import sys
from pathlib import Path
from typing import Callable, Optional, Tuple

from black_hole_env.envs.mutable_black_hole_game import Board

# Auto-detect architecture and system (Linux vs Darwin/macOS)
system = platform.system().lower()
machine = platform.machine().lower()

# Binary path for IPC daemon (fallback)
if "darwin" in system:
    # macOS Host
    if "arm" in machine or "aarch64" in machine:
        DEFAULT_SOLVER_PATH = (
            Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / "solve_v4_darwin_aarch64"
        )
    else:
        DEFAULT_SOLVER_PATH = (
            Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / "solve_v4_darwin_x86_64"
        )
else:
    # Linux Host/Container
    if "arm" in machine or "aarch64" in machine:
        DEFAULT_SOLVER_PATH = (
            Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / "solve_v4_linux_aarch64"
        )
    else:
        DEFAULT_SOLVER_PATH = (
            Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / "solve_v4_linux_x86_64"
        )

# Resilient fallback to generic path if the arch-specific one is not found
if not DEFAULT_SOLVER_PATH.exists():
    generic_path = Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / "solve_v4_linux"
    if generic_path.exists():
        DEFAULT_SOLVER_PATH = generic_path

# Shared library path for FFI
lib_suffix = "dylib" if "darwin" in system else "so"
if "darwin" in system:
    if "arm" in machine or "aarch64" in machine:
        DEFAULT_LIB_PATH = (
            Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / f"libblack_hole_solver_darwin_aarch64.{lib_suffix}"
        )
    else:
        DEFAULT_LIB_PATH = (
            Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / f"libblack_hole_solver_darwin_x86_64.{lib_suffix}"
        )
else:
    if "arm" in machine or "aarch64" in machine:
        DEFAULT_LIB_PATH = (
            Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / f"libblack_hole_solver_linux_aarch64.{lib_suffix}"
        )
    else:
        DEFAULT_LIB_PATH = (
            Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / f"libblack_hole_solver_linux_x86_64.{lib_suffix}"
        )

# Resilient fallback to generic path if the arch-specific library is not found
if not DEFAULT_LIB_PATH.exists():
    generic_lib_path = Path(__file__).resolve().parents[2] / "black-hole-rust" / "bin" / f"libblack_hole_solver.{lib_suffix}"
    if generic_lib_path.exists():
        DEFAULT_LIB_PATH = generic_lib_path
    else:
        target_path = Path(__file__).resolve().parents[2] / "black-hole-rust" / "target" / "release" / f"libblack_hole_solver.{lib_suffix}"
        if target_path.exists():
            DEFAULT_LIB_PATH = target_path

DEFAULT_BOOK_PATH = (
    Path(__file__).resolve().parents[2] / "opening-book" / "book_v3.jsonl.pybook"
)


def maybe_codesign_binary(binary_path: Path):
    """Ad-hoc sign ARM64/Apple Silicon Mach-O binaries on macOS to prevent SIGKILL on launch."""
    if "darwin" in platform.system().lower() and binary_path.exists():
        try:
            subprocess.run(
                ["codesign", "-s", "-", "--force", str(binary_path)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False
            )
        except Exception:
            pass


# Automatically sign the selected binary/library at load time if on macOS
maybe_codesign_binary(DEFAULT_SOLVER_PATH)
maybe_codesign_binary(DEFAULT_LIB_PATH)

# Try loading the dynamic library for FFI
_solver_lib = None
class SolveResult(ctypes.Structure):
    _fields_ = [
        ("move_idx", ctypes.c_int32),
        ("score", ctypes.c_int32),
        ("status", ctypes.c_int32),
    ]

lib_path = os.environ.get("BLACK_HOLE_SOLVER_LIB", str(DEFAULT_LIB_PATH))
if Path(lib_path).exists():
    try:
        _solver_lib = ctypes.CDLL(lib_path)
        _solver_lib.init_solver.argtypes = [ctypes.c_char_p, ctypes.c_bool, ctypes.c_size_t]
        _solver_lib.init_solver.restype = ctypes.c_void_p

        _solver_lib.solve_board.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_bool, ctypes.c_bool, ctypes.c_uint64]
        _solver_lib.solve_board.restype = SolveResult

        _solver_lib.free_solver.argtypes = [ctypes.c_void_p]
        _solver_lib.free_solver.restype = None
    except Exception as e:
        print(f"Warning: Failed to load FFI solver library: {e}. Falling back to IPC daemon.", file=sys.stderr)
        _solver_lib = None
else:
    # Dynamic library not found at this location; silent fallback to IPC
    pass

# Global cache for running daemon processes (IPC fallback)
_DAEMONS = {}
_DAEMON_PID = None

# Global cache for FFI solver contexts
_CONTEXTS = {}
_CONTEXT_PID = None


def get_daemon(solver_bin: str, book_path: str, use_book: bool, win_loss: bool) -> subprocess.Popen:
    global _DAEMON_PID
    current_pid = os.getpid()
    if _DAEMON_PID != current_pid:
        _DAEMONS.clear()
        _DAEMON_PID = current_pid

    key = (solver_bin, book_path, use_book, win_loss)
    if key not in _DAEMONS or _DAEMONS[key].poll() is not None:
        # Ad-hoc sign the target binary in case it's overridden
        maybe_codesign_binary(Path(solver_bin))

        # Build daemon command
        cmd = [
            solver_bin,
            "--mode", "daemon",
        ]
        if use_book and book_path and os.path.exists(book_path):
            cmd.extend(["--book-path", book_path])
        else:
            cmd.append("--no-book")
        if win_loss:
            cmd.append("--win-loss")

        # Start background solver daemon
        process = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,  # Line-buffered
        )

        # Verify that the daemon started successfully and did not crash immediately
        import time
        time.sleep(0.02)  # Give the OS 20ms to spawn and initialize linking/loading
        exit_code = process.poll()
        if exit_code is not None:
            stderr_output = ""
            try:
                stderr_output = process.stderr.read().strip()
            except Exception:
                pass
            raise RuntimeError(
                f"Failed to start solver daemon (exit code: {exit_code}, stderr: {stderr_output})"
            )

        _DAEMONS[key] = process
    return _DAEMONS[key]


def get_solver_context(book_path: str, use_book: bool) -> ctypes.c_void_p:
    global _CONTEXT_PID
    current_pid = os.getpid()
    if _CONTEXT_PID != current_pid:
        _CONTEXTS.clear()
        _CONTEXT_PID = current_pid

    key = (book_path, use_book)
    if key not in _CONTEXTS:
        book_path_bytes = book_path.encode("utf-8") if book_path else None
        # Passing 0 as the third parameter uses the default TT size configured in Rust
        ctx_ptr = _solver_lib.init_solver(book_path_bytes, use_book, 0)
        if not ctx_ptr:
            raise RuntimeError("Failed to initialize FFI Rust solver context")
        _CONTEXTS[key] = ctx_ptr
    return _CONTEXTS[key]


def win_or_loss(score: int) -> int:
    if score > 0:
        return 1
    elif score < 0:
        return -1
    else:
        return 0


def run_rust_solver(
    board: Board,
    scorer: Optional[Callable[[int], int]] = None,
    shuffle: bool = True,
    use_book: bool = True,
) -> Tuple[int, int]:
    # Extract the moves history from board.data[2]
    filled = board.filled
    history_arr = board.data[2]
    played_moves = [str(history_arr[i]) for i in range(filled)]
    moves_str = ",".join(played_moves)

    # Determine paths
    solver_bin = os.environ.get("BLACK_HOLE_SOLVER_BIN", str(DEFAULT_SOLVER_PATH))
    book_path = os.environ.get("BLACK_HOLE_BOOK_PATH", str(DEFAULT_BOOK_PATH))
    win_loss = scorer is not None

    # Use FFI if library loaded successfully
    if _solver_lib is not None:
        try:
            seed = random.randint(0, (1 << 63) - 1) if shuffle else 0
            ctx = get_solver_context(book_path, use_book)
            res = _solver_lib.solve_board(
                ctx,
                moves_str.encode("utf-8"),
                win_loss,
                shuffle,
                seed
            )
            if res.status != 0:
                raise RuntimeError("FFI solver returned failure status code")
            return int(res.move_idx), int(res.score)
        except Exception as e:
            # Fallback to daemon if FFI call fails
            print(f"Warning: FFI solver call failed ({e}). Falling back to IPC daemon.", file=sys.stderr)

    # Fallback: Fetch or spawn a persistent solver daemon (IPC)
    try:
        proc = get_daemon(solver_bin, book_path, use_book, win_loss)

        # Generate a seed if shuffling is enabled
        seed = random.randint(0, (1 << 63) - 1) if shuffle else 0

        # Construct JSON-Lines query payload
        query = {
            "moves": moves_str,
            "seed": seed,
            "shuffle": shuffle,
            "win_loss": win_loss,
        }

        # Write to daemon stdin
        proc.stdin.write(json.dumps(query) + "\n")
        proc.stdin.flush()

        # Read line response from daemon stdout
        line = proc.stdout.readline()
        if not line:
            # Gather stderr diagnostics since daemon closed
            stderr_output = ""
            try:
                # Since the process terminated, read() will not block
                stderr_output = proc.stderr.read().strip()
            except Exception:
                pass
            exit_code = proc.poll()
            raise RuntimeError(
                f"Daemon connection closed unexpectedly (exit code: {exit_code}, stderr: {stderr_output})"
            )

        data = json.loads(line)
        if "error" in data:
            raise RuntimeError(data["error"])

        return int(data["move"]), int(data["score"])

    except Exception as e:
        # If the daemon fails, clean up the process entry
        key = (solver_bin, book_path, use_book, win_loss)
        if key in _DAEMONS:
            try:
                _DAEMONS[key].kill()
            except Exception:
                pass
            del _DAEMONS[key]
        raise e


def maxmin(
    board: Board,
    scorer: Optional[Callable[[int], int]] = None,
    shuffle: bool = True,
    use_book: bool = True,
) -> Tuple[int, int]:
    return run_rust_solver(board, scorer=scorer, shuffle=shuffle, use_book=use_book)


def minmax(
    board: Board,
    scorer: Optional[Callable[[int], int]] = None,
    shuffle: bool = True,
    use_book: bool = True,
) -> Tuple[int, int]:
    return run_rust_solver(board, scorer=scorer, shuffle=shuffle, use_book=use_book)
