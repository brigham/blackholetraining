"""Build the fixed AlphaHole evaluation set: exactly labeled positions at every ply.

Samples up to --perply positions per ply (0..19) from book-format sources and
writes them in book format, shuffled within each ply so that taking the first N
records of a ply (labeled_eval -perply N) is a uniform random subset:

  * plies 0-5   -- the opening book (every canonical position, uniform)
  * plies 6-19  -- cmd/gap_label output (positions sampled on-policy from the
                   shipped net's MCTS, then labeled exactly)

The book and labels are used ONLY to grade AlphaHole nets, never to train them.
A .meta.json next to the output records sources, seed and per-ply counts.

Usage:
  uv run python scripts/build_az_evalset.py [--perply 500] [--seed 7]
"""

from __future__ import annotations

import argparse
import json
import random
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BOOK_DIR = ROOT.parent / "opening-book"
DEFAULT_SOURCES = [
    BOOK_DIR / "book_v3.jsonl",
    BOOK_DIR / "gap-labels" / "gap_ply6_2k.jsonl",
    BOOK_DIR / "gap-labels" / "gap_ply7_5k.jsonl",
    BOOK_DIR / "gap-labels" / "gap_ply8_10k.jsonl",
    BOOK_DIR / "gap-labels" / "gap_ply9_19_500.jsonl",
    BOOK_DIR / "gap-labels" / "gap_ply10-18_3200.jsonl",
]
DEFAULT_OUT = ROOT / "runs" / "evalset_v1.jsonl"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--perply", type=int, default=500)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--source", type=Path, action="append",
                    help="book-format JSONL source (repeatable; default: book + gap labels)")
    args = ap.parse_args()
    sources = args.source or DEFAULT_SOURCES

    # Reservoir-sample per ply so the 222 MB book streams in constant memory.
    rng = random.Random(args.seed)
    reservoirs: dict[int, list[str]] = defaultdict(list)
    seen: dict[int, int] = defaultdict(int)
    for src in sources:
        if not src.exists():
            print(f"skipping {src} (not found)")
            continue
        print(f"reading {src}")
        with open(src) as f:
            for line in f:
                rec = json.loads(line)
                if not rec.get("moves"):
                    continue
                ply = rec["ply"]
                seen[ply] += 1
                res = reservoirs[ply]
                if len(res) < args.perply:
                    res.append(line)
                else:
                    j = rng.randrange(seen[ply])
                    if j < args.perply:
                        res[j] = line

    args.out.parent.mkdir(parents=True, exist_ok=True)
    counts = {}
    with open(args.out, "w") as out:
        for ply in sorted(reservoirs):
            lines = reservoirs[ply]
            rng.shuffle(lines)
            out.writelines(lines)
            counts[ply] = len(lines)
            print(f"  ply {ply:2d}: {len(lines):4d} of {seen[ply]}")
    meta = {
        "perply": args.perply,
        "seed": args.seed,
        "sources": [{"path": str(s), "bytes": s.stat().st_size} for s in sources if s.exists()],
        "counts": counts,
        "available": dict(sorted(seen.items())),
    }
    args.out.with_suffix(".meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(f"wrote {sum(counts.values())} positions to {args.out}")


if __name__ == "__main__":
    main()
