# Strategy complexity vs. guarantee — running notes

Question: how simple can a 6-row Black Hole strategy be while still
*guaranteeing* a result against a perfect opponent? Map complexity
(rules / description length + exact lookahead depth) against worst-case
result, for both seats. Game value: P1 wins by exactly +1 from every opening.

Prior study (docs/strategy-compression-*.md): pairing strategies refuted,
38-feature trees saturate ~93–97% book coverage and lose the +1 at ply 6.
That study only asked for "+1 at 0 lookahead". This one maps the whole curve.

## Definitions (fixed for the whole study)

- **Margin** is own-perspective: +1 = my side wins by 1. P1 perfect = +1,
  P2 perfect = −1.
- **Lookahead L** = plies searched *after* my candidate move. L=0 is a pure
  rule. A strategy with lookahead L plays exactly (perfectly) in the last
  L+1 plies of the game automatically, because its horizon reaches the end.
- **Exact tail T**: the strategy's rules are consulted only while more than
  T plies remain. Once T or fewer plies remain, it plays minimax-perfect.
  Reported lookahead for such a strategy = T−1 (the search needed to be
  exact there). "Rule + tail T" is the hybrid family.
- **Guarantee** = exact min over ALL opponent move sequences (every reply,
  not sampled), strategy deterministic, computed by
  `black-hole-go/cmd/strat_curve verify`. Tail positions are valued by the
  exact solver (plies ≤6 by the book, which is only used by the verifier,
  never by a strategy).

## Tooling (black-hole-go/cmd/strat_curve)

- Own engine + exact αβ solver with bound TT; cross-checked vs. the book at
  plies 4, 5, 6 (0 mismatches) and vs. `value_position` at plies 6–12.
- Book loader: the local `opening-book/book_v3.jsonl` is the pre-merged copy
  with ply 5 (432,272 entries); plies 1–4 entries have no `line`, positions
  are rebuilt from `cells` (piece values encode placement order).
- `verify -strat S -seat 1,2 -tail T`: exact worst case + witness line.
- `games`: random perfect-play games (uniform among optimal moves).

Costs (M1 Max, 10 cores): exact solve ≈ 8 s at ply 6, 0.6 s at ply 8,
0.03 s at ply 10, ms at ply 12. Verification cost ≈ (# opponent sequences
up to the switch ply) × (tail solve). P1 seat, switch ply s: 80k leaves at
s=8, 0.97M at s=10, 9.7M at s=12, 77M at s=14, 3.7B at s=20.

## Log

### Look at real positions (56 random perfect-play games)

- Final hole: interior (deg 6) 55%, edge 41%, corner 4%.
- P(piece ends adjacent to the hole) by value: 1–5: 7–18% (below the 25%
  base rate); 8–10: 30–70% (P2's −10: 70%). The hole region is filled LAST,
  so late (big) pieces are the ones that get swallowed. Supports "early
  pieces decide which cells stay empty; late pieces decide where weight goes".
  Does NOT (yet) support "low pieces are padding": in perfect play low pieces
  sit away from the hole.
- Slack (fraction of legal moves that lose ≥1 / ≥2 vs. optimal), P1:
  ply 2: 34% / 0%; ply 4: 46% / 1%; ply 6: 53% / 6%; ply 8: 55% / 12%;
  ply 12: 61% / 20%; ply 16: 58% / 39%. P2: ply 1: 10%/0; ply 5: 61%/19%.
  ⇒ the +1 is fragile from ply 2, but a *draw* is very forgiving early:
  no P1 move at ply 2 loses 2 points.
- Perfect play looks diverse — no visible template in the boards.

### Baseline: max-degree rule + exact tail

| seat | tail T | worst |
|---|---|---|
| P1 | 12 | −3 |
| P1 | 10 | −6 |
| P2 | 12 | −6 |

Four naive early moves cost 4 points vs. perfect play.

### Baseline: search on banked points ("locked score" eval), no other rules

Eval = sum of already-safe pieces; L plies after own move; ties by
degree-then-index. Exact worst case, full enumeration:

| seat | L | worst | cost |
|---|---|---|---|
| P1 | 1 | −19 | 1.86B leaves, 405 s |
| P1 | 3 | −20 | 464M leaves, 1045 s |

Deeper search on banked points does *not* help: banked points early are ~0
everywhere, so the tie-break (play inward) decides the opening, and that
opening is exploited. **Negative result: lookahead without a positional
eval buys nothing until the horizon reaches the end.**

### H1: early P1 pieces belong on the rim

Book, ply 2: moves that drop the win to a draw are mostly interior cells
(4,7,8,11,12,13); rim cells mostly keep +1. Opposite of the "play inward"
cue from the prior study. Testing with fixed priority lists.

Ops note: rim-first lines hit ply-5 book entries that have only a root
value (the documented ply-5 gap); `strat_curve fillgap` solves their
children once into `docs/strategy-curve/book-fill-ply5.jsonl`.

Bug fixed in my own tooling (not the book): the canonical key treats *safe*
pieces as interchangeable (only their locked sum matters), so a book entry
can match a position whose safe +1/−1 sit on swapped cells. Orientation
matching now compares occupancy only for safe cells. After the fix all
positions through ply 6 are exact lookups (enumerated: 432,272 positions at
plies 0–5, none missing). The 13 "root-only" ply-5 entries were solved
anyway (`book-fill-ply5.jsonl`, all consistent with the book, value +1).

### Rule language

Lexicographic preference list over one-sentence move keys (each maximised,
`-key` = minimised), ties → lowest cell index (reading order), optional
forced opening `openX`. Keys (14): rim, corner, edge, interior, adjOpp,
adjOwn, isolated, openNbrs (empty neighbours of the new piece), sealOwn,
noSealOpp, nearOppMax, awayOwnMax, nearLast, holePot (mean over empty
cells of "margin if this were the hole"). Complexity = number of keys
(+1 if an opening is forced).

`rulesearch` enumerates ALL lists up to length k (28 signed atoms, no
repeated key, × 6 opening options) and walks every reachable line exactly
(book values, tails whose switch ply ≤ 6).

### Results at the deep-lookahead end (book-exact)

P1, tail 14 (rules decide plies 0, 2, 4; lookahead 13 afterwards):

| rule | keys | worst |
|---|---|---|
| `first` (reading order, no keys) | 0 | **0 (draw)** |
| `degree` (play inward) | 1 | −1 |
| `rim`, `-openNbrs`, `holePot` | 1 | 0 |
| best of all ≤4-key lists (≈3.6M rules) | 4 | 0; +1 fails at 2/381 decisions |

**Negative result (bank-relative):** no lexicographic list of ≤4 keys from
this bank, with any forced opening, keeps +1 even with 13 plies of exact
lookahead. The 2 residual failures are ply-4 positions reached after
corner 0 then corner 15 (lines [0,11,15,12], [0,12,15,11]) where only 1–3
of 16 moves keep the win; the bank cannot single them out.
Plateau: 6 fails (1 key) → 3 (2 keys) → 2 (3 keys) → 2 (4 keys).

P2, tail 15 (rules decide plies 1, 3):

| rule | keys | worst |
|---|---|---|
| `first` | 0 | −2 |
| `rim` | 1 | −2 |
| `degree` | 1 | −3 |
| **`adjOpp` + `-openNbrs`** ("touch the most opponent pieces; then the cell with fewest empty neighbours") | 2 | **−1 = perfect** |

### Shrinking the tail (exact verify, solver at the switch ply)

| seat | rule | keys | tail T (lookahead T−1) | worst | cost |
|---|---|---|---|---|---|
| P1 | `first` (reading order) | 0 | 12 (11) | **0** | 80,640 leaves, 239 s |
| P1 | `-openNbrs` | 1 | 12 (11) | 0 | 493 s |
| P1 | `holePot` | 1 | 12 (11) | 0 | 386 s |
| P1 | `-openNbrs+holePot` | 2 | 12 (11) | 0 | 530 s |
| P2 | `first` | 0 | 13 (12) | −3 | 101,745 leaves, 725 s |
| P2 | `adjOpp+-openNbrs` | 2 | 13 (12) | **−5** | 542 s |

**Cliff:** the P2 rule that is perfect (−1) at tail 15 guarantees only −5
at tail 13 — one more rule decision (ply 5) costs 4 points
(witness 18,17,3,1,7,6,9). Rules tuned where the tail hides their weakness
don't transfer to shallower tails; reading order degrades gently (−2 → −3).

Full tail sweep (exact worst case; lookahead = T−1):

P1 (perfect = +1):

| rule | keys | T=14 | T=12 | T=10 | T=8 |
|---|---|---|---|---|---|
| `first` (reading order) | 0 | 0 | 0 | −3 | −6 |
| `-openNbrs` | 1 | 0 | 0 | −3 | −6 |
| `holePot` | 1 | 0 | 0 | −2 | −6 |
| `-openNbrs+holePot` | 2 | 0 | 0 | −2 | **−3** |
| `degree` (play inward) | 1 | −1 | −3 | −6 | |

P2 (perfect = −1):

| rule | keys | T=15 | T=13 | T=11 | T=9 |
|---|---|---|---|---|---|
| `first` | 0 | −2 | −3 | −5 | −6 |
| `adjOpp+-openNbrs` | 2 | **−1** | −5 | −6 | −9 |

Observations:
- P1's draw breaks between lookahead 11 and 9 for every rule tested.
- At lookahead 7, the 2-key P1 rule beats every 1-key rule by 3 points:
  keys that are useless alone (−6) combine usefully.
- The P2 rule optimised at T=15 is *worse than no rule* at T≤11. A rule
  must be fitted at the depth it will be used.

### Fitting rules at shorter tails: `rulescan`

Exact pass/fail ("worst ≥ target?") per rule, fail-fast, with a per-rule
time limit (UNKNOWN = no counterexample found in time, NOT a pass). Before
the search, each rule is probed by replaying opponent move sequences from
earlier counterexamples (one exact solve per line). This settles most
failures instantly (42 of the first 55).

P1, tail 10, target −1 (best known −2), all 756 lists of ≤2 keys, 20 s
limit: 0 pass, 713 fail, 43 unknown. The unknowns are corner-first
rules (`corner`, `corner+…`), `-openNbrs+…` and `holePot+…` variants.
`-openNbrs+holePot` is among them and is known to be −2, so UNKNOWN only
means "rare counterexample". Rescanning the 43 with a 300 s limit.

Rescan (300 s limit): all 43 FAIL, every one with a counterexample ≤ −2
(30 by replay). **Result: at tail 10 (lookahead 9) no P1 rule of ≤2 keys
guarantees better than −2; `holePot` (1 key) achieves −2.** Exact frontier
for this bank at this depth.

**Monotonicity:** a decision that loses value against perfect play cannot
be recovered, so a rule that fails target t at tail T also fails it at every
shorter tail. The T=14 result "+1 impossible with ≤4 keys" therefore holds at
all T ≤ 14; likewise "≥−1 impossible with ≤2 keys" holds for all T ≤ 10.

P2, tail 15: no 1-key rule reaches −1 (best has 17 failing decisions), so
`adjOpp+-openNbrs` is minimal in this bank for the perfect P2 result.

Queued scans: P2 T=13 target −2; P1 T=8 target −2; P2 T=11 target −4
(all ≤2 keys).

Verifier speed-up: once every remaining own move is inside the exact tail,
the worst case at an opponent-to-move node is just that position's minimax
value, so it is valued directly instead of expanding opponent replies.
Re-verified all earlier results (identical values). Depth parity: P1 tail
2k+1 ≡ 2k; P2 tail 2k ≡ 2k−1. So P2 T=13 (decisions at plies 1,3,5) is
book-exact.

P2, tail 13 (≡14), target −2, all lists ≤3 keys (book-exact walk): none
passes (best fails 10/7203 decisions). **Frontier: reading order (0 keys)
= −3, and ≤3 keys cannot do better.**

P1, tail 8, target −2, all 756 lists ≤2 keys: 0 pass, 756 fail (710 by
replay). **Frontier at lookahead 7: best with ≤2 keys is −3
(`-openNbrs+holePot`); 1 key and 0 keys: −6.**
