"""Extract the real numbers and positions the video shows.

Reads the shared 6-row opening book (../opening-book/book_v3.jsonl, plies 0-5
merged) and the 5-row book, and drives black-hole-go's evaluate_position for
positions past the book. Writes data/facts.json. Stdlib only.

    python3 scripts/extract_data.py
"""
import json, random, subprocess, sys, collections
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BOOK6 = ROOT / "opening-book/book_v3.jsonl"
BOOK5 = ROOT / "black-hole-ts/public/smallgame_book.jsonl"
EVAL = ROOT / "black-hole-go/bin/evaluate_position"
OUT = Path(__file__).resolve().parents[1] / "data/facts.json"
ROWS, N = 6, 21
SEED = 2026

def idx(r, c): return r * (r + 1) // 2 + c
CELLS = [(r, c) for r in range(ROWS) for c in range(r + 1)]
# Barycentric coords (i, j, k) with i+j+k = ROWS-1; the 6 permutations are D3.
BARY = [(r - c, c, ROWS - 1 - r) for r, c in CELLS]
FROM_BARY = {b: n for n, b in enumerate(BARY)}
PERMS = [(0, 1, 2), (1, 2, 0), (2, 0, 1), (1, 0, 2), (0, 2, 1), (2, 1, 0)]
SYMS = [[FROM_BARY[tuple(BARY[n][p] for p in perm)] for n in range(N)] for perm in PERMS]

def image(cells, s):
    out = [0] * N
    for n, v in enumerate(cells):
        out[SYMS[s][n]] = v
    return tuple(out)

def load_book():
    book = {}
    dist5 = collections.Counter()
    with open(BOOK6) as f:
        for line in f:
            e = json.loads(line)
            book[tuple(e["cells"])] = e
            if e["ply"] == 5:
                dist5[e["score"]] += 1
    return book, dist5

def lookup(book, cells):
    """Return {actual_cell: score} for a position via its canonical book entry."""
    for s in range(6):
        e = book.get(image(cells, s))
        if e:
            # entry frame = SYMS[s](actual); map moves back with the inverse.
            inv = {SYMS[s][n]: n for n in range(N)}
            return {inv[m["move"]]: m["score"] for m in e["moves"]}, e["score"]
    return None, None

class Solver:
    def __init__(self):
        self.p = subprocess.Popen([str(EVAL)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    def moves(self, seq):
        self.p.stdin.write(json.dumps({"id": 0, "moves": seq}) + "\n"); self.p.stdin.flush()
        r = json.loads(self.p.stdout.readline())
        if r.get("error"): raise RuntimeError(r["error"])
        return {m["move"]: m["score"] for m in r["moves"]}, r["score"]

def piece(ply):  # ply 0 -> +1, 1 -> -1, 2 -> +2 ...
    v = ply // 2 + 1
    return v if ply % 2 == 0 else -v

def main():
    print("loading book...", file=sys.stderr)
    book, dist5 = load_book()
    root = book[tuple([0] * N)]
    facts = {
        "root6": {"score": root["score"], "moves": {m["move"]: m["score"] for m in root["moves"]}},
        "plyCounts": dict(collections.Counter(e["ply"] for e in book.values())),
        "ply5ValueDist": dict(sorted(dist5.items())),
    }
    with open(BOOK5) as f:
        for line in f:
            e = json.loads(line)
            if e["ply"] == 0:
                facts["root5"] = {"score": e["score"], "moves": {m["move"]: m["score"] for m in e["moves"]}}

    # The "twin corners" exhibit from docs/strategy-compression-report.md:
    # P1 opens 4, P2 plays 0, P1 5, P2 1; now P1 places +3.
    seq = [4, 0, 5, 1]
    cells = [0] * N
    for p, m in enumerate(seq): cells[m] = piece(p)
    scores, val = lookup(book, cells)
    facts["twins"] = {"moves": seq, "value": val, "scores": scores}

    # A perfectly played game: each side picks an optimal move; ties are
    # broken by a seeded RNG so the game looks natural but is reproducible. Record the full
    # per-move score map at every ply (the "solver's eye view").
    solver = Solver()
    rng = random.Random(SEED)
    seq, cells, plies = [], [0] * N, []
    for ply in range(N - 1):
        sc, val = lookup(book, cells) if ply <= 5 else (None, None)
        if sc is None:
            sc, val = solver.moves(seq)
        best = max(sc.values()) if ply % 2 == 0 else min(sc.values())
        mv = rng.choice(sorted(m for m, s in sc.items() if s == best))
        plies.append({"ply": ply, "value": val, "scores": sc, "move": mv})
        print(f"ply {ply}: value {val} play {mv}", file=sys.stderr)
        seq.append(mv); cells[mv] = piece(ply)
    hole = [n for n in range(N) if cells[n] == 0][0]
    facts["perfectGame"] = {"moves": seq, "plies": plies, "hole": hole, "cells": cells}
    OUT.write_text(json.dumps(facts, indent=1))
    print("wrote", OUT, file=sys.stderr)

if __name__ == "__main__":
    main()
