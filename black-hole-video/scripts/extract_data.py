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

def neighbors(n):
    r, c = CELLS[n]
    near = [(r - 1, c - 1), (r - 1, c), (r, c - 1), (r, c + 1), (r + 1, c), (r + 1, c + 1)]
    return [idx(a, b) for a, b in near if 0 <= b <= a < ROWS]

def patches(cells_set):
    """Number of connected groups in a set of cells."""
    seen, k = set(), 0
    for start in cells_set:
        if start in seen: continue
        k += 1
        stack = [start]
        while stack:
            x = stack.pop()
            if x in seen: continue
            seen.add(x)
            stack += [y for y in neighbors(x) if y in cells_set]
    return k

def patterns(book):
    """What the hint overlay shows over the first few moves (patterns scene).

    Follows every line where nobody has yet thrown the +1 away: blue opens
    anywhere, orange replies keeping +1, blue keeps +1, orange keeps +1.
    Counts are over actual (not symmetry-merged) move sequences.
    """
    def after(seq):
        cells = [0] * N
        for p, m in enumerate(seq): cells[m] = piece(p)
        return lookup(book, cells)[0]

    out = {"replies": {}, "examples": {}, "byOpening": {}}
    # Orange's first reply, for one opening from each kind of cell.
    for o in (0, 1, 3, 4, 7):
        out["replies"][o] = after([o])
    for seq in ([0, 4], [0, 17], [4, 11]):
        out["examples"]["-".join(map(str, seq))] = after(seq)
    one_patch = with_draws = 0
    for o in range(N):
        bad2, bad3, single3, lines3 = [], [], 0, 0
        for a, va in after([o]).items():
            if va != 1: continue
            s2 = after([o, a])
            draws = {m for m, v in s2.items() if v < 1}
            bad2.append(len(draws) / len(s2))
            if draws:
                with_draws += 1
                one_patch += patches(draws) == 1
            for b, vb in s2.items():
                if vb != 1: continue
                for d, vd in after([o, a, b]).items():
                    if vd != 1: continue
                    s4 = after([o, a, b, d])
                    lines3 += 1
                    bad3.append(sum(v < 1 for v in s4.values()) / len(s4))
                    single3 += sum(v >= 1 for v in s4.values()) == 1
        out["byOpening"][o] = {"blue2Bad": sum(bad2) / len(bad2), "blue3Bad": sum(bad3) / len(bad3),
                               "blue3Lines": lines3, "blue3OnlyOne": single3}
    out["onePatch"] = {"positions": with_draws, "onePatch": one_patch}
    return out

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
    facts["patterns"] = patterns(book)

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
