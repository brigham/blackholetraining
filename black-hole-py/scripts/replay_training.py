#!/usr/bin/env python3
"""Safely replay a train2.py invocation recorded in model provenance."""

import argparse
import json
import os
import shlex
import sys
from pathlib import Path


REPO_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = REPO_DIR / "models"


class ReplayError(ValueError):
    pass


def replay_argv(path: Path) -> list[str]:
    try:
        payload = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ReplayError(f"could not read {path}: {error}") from error

    argv = payload.get("invocation", {}).get("argv")
    if not isinstance(argv, list) or not argv or not all(isinstance(arg, str) for arg in argv):
        raise ReplayError(f"{path} does not contain invocation.argv")
    if Path(argv[0]).name != "train2.py":
        raise ReplayError(f"refusing to replay non-train2 command from {path}: {argv[0]}")

    # Provenance may contain a path from another machine. Replay from this checkout.
    return ["train2.py", *argv[1:]]


def latest_replayable_file() -> Path:
    if not MODELS_DIR.is_dir():
        raise ReplayError(f"models directory not found: {MODELS_DIR}")
    candidates = sorted(MODELS_DIR.glob("*.json"), key=lambda path: path.stat().st_mtime,
                        reverse=True)
    for candidate in candidates:
        try:
            replay_argv(candidate)
            return candidate
        except ReplayError:
            continue
    raise ReplayError(f"no replayable training provenance found in {MODELS_DIR}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("provenance", nargs="?",
                        help="Model .json (or matching .zip); defaults to latest replayable run")
    parser.add_argument("--latest", action="store_true",
                        help="Replay the newest invocation in models/")
    parser.add_argument("--print-only", action="store_true",
                        help="Print the command without running it")
    args = parser.parse_args()

    if args.latest and args.provenance:
        parser.error("provide a provenance file or --latest, not both")

    try:
        if args.provenance:
            path = Path(args.provenance)
            if path.suffix == ".zip":
                path = path.with_suffix(".json")
            if not path.is_absolute():
                path = REPO_DIR / path
        else:
            path = latest_replayable_file()
        argv = replay_argv(path)
    except ReplayError as error:
        parser.error(str(error))

    command = ["uv", "run", *argv]
    try:
        display_path = path.relative_to(REPO_DIR)
    except ValueError:
        display_path = path
    print(f"Replaying {display_path}:")
    print(shlex.join(command), flush=True)
    if not args.print_only:
        os.chdir(REPO_DIR)
        os.execvp(command[0], command)


if __name__ == "__main__":
    main()
