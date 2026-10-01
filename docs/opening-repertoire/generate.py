"""Build the memorizable opening repertoire page from the 6-row opening book.

    python3 docs/opening-repertoire/generate.py [path/to/book_v3.jsonl]

Reads plies 0-4 of the book (default: opening-book/book_v3.jsonl) and writes
opening-repertoire.html next to this script from template.html. Standard
library only.

- P1: corner opening (cell 0). Second-move answers per P2 reply come from a
  search for a few shared default cells; third-move maps are an exact minimum
  set of answer cells covering all P2 replies (default = most replies).
- P2: for each of the 5 opening orbits, the value-keeping reply whose
  second-move map needs the fewest cells (ties: most P1 slips to a draw).

Every recommended move is asserted to keep the book value. Among equally good
moves, the choice minimizes what must be memorized; it does not look at how
forgiving a move is later in the game.
"""
import itertools
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
N = 6
CELLS = [(r, c) for r in range(N) for c in range(r + 1)]
IDX = {rc: i for i, rc in enumerate(CELLS)}
EMPTY = (0,) * 21
# Left-right mirror through the top corner.
MIR = [0, 2, 1, 5, 4, 3, 9, 8, 7, 6, 14, 13, 12, 11, 10, 20, 19, 18, 17, 16, 15]


def _symmetries():
    out = []
    for p in itertools.permutations(range(3)):
        m = []
        for r, c in CELLS:
            t = (c, r - c, N - 1 - r)
            u = [t[p[0]], t[p[1]], t[p[2]]]
            m.append(IDX[(u[0] + u[1], u[0])])
        out.append(m)
    return out


SYMS = _symmetries()


def images(cs):
    for m in SYMS:
        out = [0] * 21
        for i, v in enumerate(cs):
            out[m[i]] = v
        yield tuple(out), m


def load_book(path):
    """Canonical position -> (value, {move: score} in stored orientation, stored cells)."""
    book = {}
    with open(path) as f:
        for line in f:
            e = json.loads(line)
            if e["ply"] > 4:
                continue
            cs = tuple(e["cells"])
            key = min(t for t, _ in images(cs))
            book[key] = (e["score"], {m["move"]: m["score"] for m in e["moves"]}, cs)
    return book


def play(cs, mv):
    """Place the next piece: P1 plays +n on even plies, P2 plays -n on odd ones."""
    ply = sum(1 for v in cs if v)
    n = ply // 2 + 1
    cs = list(cs)
    cs[mv] = n if ply % 2 == 0 else -n
    return tuple(cs)


class Book:
    def __init__(self, path):
        self.book = load_book(path)

    def lookup(self, cs):
        """(value, {move: score}) with moves in cs's own orientation. Scores are P1's margin."""
        ims = list(images(cs))
        value, scores, stored = self.book[min(t for t, _ in ims)]
        for t, m in ims:
            if t == stored:
                return value, {mv: scores[m[mv]] for mv in range(21) if cs[mv] == 0}
        raise KeyError(cs)

    def best(self, cs):
        """Moves that keep the position's exact value (for whichever side is to move)."""
        v, ms = self.lookup(cs)
        return v, {m for m, s in ms.items() if s == v}


def min_cover(sets):
    """Fewest cells hitting every set, most-used cell first (exact up to 4, else greedy)."""
    def uses(c):
        return sum(1 for s in sets if c in s)
    for k in range(1, 5):
        best = None
        for combo in itertools.combinations(range(21), k):
            if all(s & set(combo) for s in sets):
                cnt = sorted((uses(c) for c in combo), reverse=True)
                if best is None or cnt > best[0]:
                    best = (cnt, combo)
        if best:
            return sorted(best[1], key=lambda c: -uses(c))
    left, out = list(sets), []
    while left:
        c = max(range(21), key=lambda c: sum(1 for s in left if c in s))
        out.append(c)
        left = [s for s in left if c not in s]
    return out


def response_map(book, pos):
    """For each opponent move from pos: the answer to play, and the resulting value."""
    opp = [x for x in range(21) if pos[x] == 0]
    sets, vals = [], {}
    for x in opp:
        v, g = book.best(play(pos, x))
        sets.append(g)
        vals[x] = v
    cover = min_cover(sets)
    answers = {x: next(c for c in cover if c in s) for x, s in zip(opp, sets)}
    for x, a in answers.items():
        v, ms = book.lookup(play(pos, x))
        assert ms[a] == v, (pos, x, a)
    return {"pos": list(pos), "answers": answers, "values": vals, "cover": cover}


def p1_second_moves(book, root, reps):
    """Pick P1's second move per P2 reply: prefer a few shared cells, allowing each
    reply's third-move map to cost at most one extra cell over its best option."""
    opt = {}
    for r in reps:
        p = play(root, r)
        _, g = book.best(p)
        opt[r] = {m: len(response_map(book, play(p, m))["cover"]) for m in g}
    best = None
    for k in range(1, 4):
        for defaults in itertools.combinations(range(21), k):
            tot, assign = 0, {}
            for r in reps:
                mn = min(opt[r].values())
                ok = [d for d in defaults if d in opt[r] and opt[r][d] <= mn + 1]
                assign[r] = min(ok, key=lambda d: opt[r][d]) if ok else min(opt[r], key=opt[r].get)
                tot += opt[r][assign[r]]
            score = tot + 2 * len(set(assign.values()))
            if best is None or score < best[0]:
                best = (score, assign)
    return best[1]


def build(book):
    root = play(EMPTY, 0)
    # One P2 reply per mirror pair (left half + center line).
    reps = sorted({min(r, MIR[r]) for r in range(1, 21)})
    left = p1_second_moves(book, root, reps)
    # template.html describes these answers in words (groups A-D); keep them in sync.
    assert left == {1: 3, 3: 14, 4: 3, 6: 18, 7: 14, 10: 4, 11: 3, 12: 14, 15: 3, 16: 4, 17: 4}, left
    ans2 = {}
    for r, a in left.items():
        ans2[r] = a
        ans2[MIR[r]] = MIR[a] if r != MIR[r] else a
    second = {"pos": list(root), "answers": ans2,
              "values": {r: book.lookup(play(root, r))[0] for r in ans2}}
    third = []
    for r in reps:
        m = response_map(book, play(play(root, r), ans2[r]))
        m.update(reply=r, answer=ans2[r])
        third.append(m)

    p2 = []
    for o in [0, 1, 3, 4, 7]:  # orbit representatives of the 21 openings
        pos = play(EMPTY, o)
        v0, ms = book.lookup(pos)
        best = None
        for r, s in sorted(ms.items()):
            if s != v0:
                continue
            m = response_map(book, play(pos, r))
            slips = sum(1 for v in m["values"].values() if v < v0)
            main = sum(1 for a in m["answers"].values() if a == m["cover"][0])
            key = (len(m["cover"]), -slips, -main)
            if best is None or key < best[0]:
                best = (key, r, m)
        p2.append({"opening": o, "first": {"pos": list(pos), "values": ms},
                   "reply": best[1], "second": best[2]})
    return {"p1": {"second": second, "third": third}, "p2": p2}


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "opening-book", "book_v3.jsonl")
    data = build(Book(path))
    with open(os.path.join(HERE, "template.html")) as f:
        page = f.read().replace("__DATA__", json.dumps(data, separators=(",", ":")))
    out = os.path.join(HERE, "opening-repertoire.html")
    with open(out, "w") as f:
        f.write(page)
    print("wrote", os.path.relpath(out, ROOT))


if __name__ == "__main__":
    main()
