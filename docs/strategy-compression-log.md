# Strategy-compression investigation log

Goal: determine whether the first-player winning strategy for 6-row Black Hole
compresses into a human-legible rule (pairing/reflection or shallow decision
tree), validated by *play* against the exact solver — or quantify that it
doesn't.

## Phase 0 — Inventory & rule confirmation (2026-08-06)

### Components found (all reused, nothing reimplemented)

| Component | Location |
|---|---|
| Game engine (source of truth) | `black-hole-go/pkg/blackhole/board.go` (`MutableBoard`) |
| Exact minimax tail solver | `black-hole-go/pkg/blackhole/minmax.go` (`Minimax`, TT, αβ) — CLIs `cmd/solve_v4`, `cmd/evaluate_position`, `cmd/play` |
| Opening book (6-row) | `opening-book/book_v3.jsonl` — 432,272 canonical entries: ply 0:1, 1:5, 2:73, 3:1333, 4:23940, 5:406920. Ply-5 shards also in `opening-book/results/task_*.json` (10k+ files, includes full move-score lists) |
| Opening book (5-row, solved) | `black-hole-ts/public/smallgame_book.jsonl` |
| MCTS (+AZ net) | `black-hole-go/pkg/blackhole/mcts.go` — MCTS-Solver bottoming out in exact minimax; not needed for this study (book + `Minimax` suffice) |
| Symmetry machinery | `bary_coord.go`: `symMaps[6][21]` — identity, rot120, rot240, and 3 reflections (D3), already used for canonical hashing and book transforms |

### Rules as read from the code (board.go / game_spec*.go)

- Board: 6-row triangle, `CellCount = 21`, row-major index `idx = row*(row+1)/2 + col`:

  ```
          0
        1  2
       3  4  5
      6  7  8  9
    10 11 12 13 14
   15 16 17 18 19 20
  ```

- Adjacency (from `init()` in board.go): up-left, up-right, left, right,
  down-left, down-right. Degree histogram: corners {0,15,20} = 2,
  edge cells {1,2,3,5,6,9,10,14,16,17,18,19} = 4,
  interior {4,7,8,11,12,13} = 6.
- Turn order (`Play`): `nextMove` starts at +1; sequence +1,−1,+2,−2,…,+10,−10.
  P1 pieces stored positive, P2 negative. Each player places 1..10 ascending. ✓
- Game over at `GameOverPly = 20`: 20 pieces placed, 1 empty cell = black hole. ✓
- Scoring (incremental in `Play`): a piece adds its **signed** value to `score`
  when its neighborhood fills ("safe" = cannot be adjacent to the hole). At the
  terminal, safe = everything except the hole's neighbors, so
  `score = Σ(all signed) − Σ(swallowed signed) = swallowedP2 − swallowedP1`.
  Positive score ⇒ P1 lost less ⇒ P1 wins; margin = score. Matches
  "swallowed counts against its own owner; lower loss wins". ✓
- Symmetries: full D3 (6 maps) via barycentric coords; book stores canonical
  positions and transforms on lookup.

### Book schema (`BookEntry`, opening_book.go)

```json
{"version":1,"hash":"<canonical zobrist hex>","ply":N,"next_move":±v,
 "score":<minimax margin, P1-positive>,"best_move":cell,
 "moves":[{"move":cell,"score":margin},...],   // ALL legal moves, exact values
 "line":[...],"cells":[21 signed values],"use_win_loss":false}
```

Crucially the book already stores the exact value of **every** legal move at
every entry (not just the best) — Phase 1's "acceptable move" labeling falls
straight out of `moves[]` for plies 0–5; the `Minimax` tail extends beyond.

### Known-fact verification

- 6-row root: score = 1, and **all 21 opening moves score exactly 1** — first-
  player win by exactly 1 from every opening. ✓
- 5-row root (smallgame book): score = 0 and all 15 openings score 0 — draw. ✓
- Ply-5 canonical entries' value distribution (position values, incl. lines
  where a player already erred): −3:3, −2:420, −1:7178, 0:187938, 1:181936,
  2:27812, 3:1603, 4:30. Only the P1-to-preserve subtree (value ≥ 1 along the
  path) matters for Phase 1.

**Status: confirmed by user; proceeding.**

## Phase 1 — Target reconstruction (2026-08-06)

Closure walk (P1 plays any move with exact child value ≥ 1; P2 plays anything),
values taken from the book's per-move exact scores:

- P1 decision nodes: ply 0: 1, ply 2: 73 (all canonical ply-2 positions),
  ply 4: 16,848 of 23,940 canonical ply-4 positions.
- Every reached P1 node has ≥ 1 acceptable move (win never breaks — sanity ✓).
- Tightness: 1 ply-2 node and 116 ply-4 nodes have exactly ONE acceptable move;
  median ply-4 node has ~11 of ~17 moves acceptable.
- Ply-6 frontier: 2,838,832 canonical nodes, values all ≥ 1
  (dist: 1→919k, 2→1.16M, 3→595k, 4→138k, 5→25k, 6→1.1k, 7→24).
- 25 canonical ply-5 positions are missing from the book (book has 406,920;
  complete set is ≥ 406,980); being re-solved exactly with
  `bin/evaluate_position` (background). They only affect frontier bookkeeping,
  not the labeled plies.
- Artifact: `scratchpad/phase1_targets.json` (nodes, per-move values,
  acceptable sets, last-P2-move context).

## Phase 3a — Pairing / reflection: REFUTED (book-exact)

Strategy shape tested: P1 opens at o, thereafter always plays σ(P2's last
move).

- **Dihedral σ** (all 6 maps × all 21 openings, exhaustive over all P2 lines
  through ply 4): best coverage 65.0% of P1 decisions (opening 3/5/6/9/17/18);
  interior openings ~53–54%. Nothing close to 100%.
- **Arbitrary perfect matching σ** on the 20 non-opening cells: sound
  backtracking over all matchings with exact constraints —
  edge (m,p) usable only if each end is an acceptable reply to the other
  (ply-2, both orders), plus pairwise edge-conflict constraints from ply-3/4
  contexts ((o,x,M(x)) then y → M(y) must stay acceptable, all four
  orderings). Result: **refuted for all 21 openings** — no perfect matching
  survives plies 0–4. For the 6 interior openings {4,7,8,11,12,13} even the
  ply-2 edge constraints alone admit no perfect matching.

Conclusion: the winning strategy is not a "mirror the opponent's last move"
rule under ANY fixed cell-matching, per opening. Scripts:
`scratchpad/phase3a_pairing.py`, `phase3a_matching_sound.py`.

## Phase 2 — Features

Three nested sets of D3-invariant, one-sentence features per (state, value,
candidate cell), in `scratchpad/features.py`:
- v1 (20): degree/orbit/axis, open neighbors, mine/opp neighbor counts+sums,
  self-safe, seals (own/opp count+value), adjacency to largest at-risk tokens,
  at-risk sums after the move.
- v2 (+12): max/min neighbor values, empties left, exposed-token counts,
  min open-neighbor counts, neighbor-emptiness degree, corner/edge distance,
  opponent's best immediate seal.
- v3 (+6): graph distances from candidate to key tokens (opp/my largest at
  risk, nearest tokens, opponent's latest, farthest empty).

## Phase 3b — Shallow trees + feature-ceiling analysis

Policy semantics: tree scores every legal move; P1 plays argmax (deterministic
tie-break). Book coverage = fraction of Phase-1 P1 nodes where the chosen move
keeps the win.

| features | depth 3 | depth 5 | unbounded (leaves) | ceiling* |
|---|---|---|---|---|
| v1 (20) | 92.2% | 92.6% | 93.0% (252) | 99.43% — 96 nodes impossible |
| v2 (32) | 91.2% | 92.2% | 93.9% (2,128) | 99.43% — same 96 nodes |
| v3 (38) | 91.2% | 93.0% | 97.1% (10,414) | 99.97% — 5 nodes impossible |

*Ceiling = best possible coverage for ANY rule over that feature set (a node is
impossible when every feature-class among its legal moves contains at least one
losing move — the rule cannot express the distinction).

Key exhibit: a ply-4 node (pieces −1,−2,+1,+2 clustered at the top corner)
where the two far corners 15 and 20 are indistinguishable by all 32 v1+v2
features — same degree, no filled neighbors — yet 15 keeps the win and 20
drops to a draw. Only global distance-to-cluster separates them (v3 fixes this
class; 5 deeper cases survive even v3).

Feature importance (depth-8/10 trees): `degree` dominates v1 (0.91);
with v2/v3, `edge_dist` (0.63) + `nbr_empty_deg` (0.14) + distance and
min-open-neighbor features carry the signal. Human heuristic reading: play
inward, keep your tokens' neighborhoods closable, stay near the action.

Memorization cost (raw representation: 21 canonical cell values + move index):
100% book coverage (plies 0–4 only!) needs an unbounded tree with **61,028
leaves** (~3.6 per decision node — a lookup table). Depth 20 / 18k leaves:
99.3%.

## Phase 4 — Play validation (in progress)

Harness: `black-hole-go/cmd/rule_validate` — deterministic P1 rule (ported
features + sklearn-tree JSON) vs ALL P2 replies, memoized min-margin DFS on
canonical hashes, terminal margins from the engine. Exact, not sampled.
Plus `cmd/value_position` (root-value-only exact solver, worker pool) for
on-policy spot checks beyond the book.

Early results:
- **max-degree heuristic**: worst-case margin −24 from opening 0
  (64.5M P2-node search). Catastrophic — P2 steers greedy-center play.
- **v3 depth-5 tree**: chooses a game-losing move at ply 2 already
  (on-policy book walk; 15 losing choices among 254 decisions). FAILS.
- **v3 depth-12 tree**: 5 losing choices at ply 4. FAILS.
- **v3 unbounded tree (10,414 leaves)**: survives plies 0–4 on-policy, but its
  first ply-6 decisions checked by the exact solver already drop the win to a
  draw. Full 5,648-state ply-6 sweep running.

Ops note: the first background batch (3 concurrent solvers) was killed —
likely memory/CPU pressure; re-running serially with streaming output.
Book-gap check: 11/25 missing ply-5 positions solved before the kill, all
value 1 (P1 win intact) — consistent with the closure's invariant; the rest
queue after the sweep.

The five v3-impossible nodes are saved in
`scratchpad/v3_impossible_nodes.json`; all are ply-4 positions where two
locally & metrically identical empty cells differ in outcome (win vs draw) —
the distinction is irreducibly global.

**Ply-6 sweep result (decisive):** the unbounded 10,414-leaf v3 tree — the
only candidate surviving plies 0–4 on-policy — chooses a win-losing move at
**1,475 / 5,648 = 26.1%** of its own reachable ply-6 decisions (1,466 draws,
9 outright losses; chosen-move value histogram: −1:9, 0:1466, 1:2672, 2:1054,
3:372, 4:69, 5:6). Any single reachable failure refutes a strategy; the sole
book-surviving rule collapses immediately past its training horizon.

Phase 4 verdict: **no candidate rule validates.** Final report in
`docs/strategy-compression-report.md`.

Book-gap closure: all 25 missing ply-5 positions solved exactly
(`value_position`); every value is +1. The closure invariant holds with no
gaps. Multi-opening worst-case-margin runs for the tree rules were abandoned
after repeated environment kills (multi-GB memo); they are superseded by the
exact on-policy refutations above.

## Addendum — per-opening rooting (2026-08-07)

Question (user): the 21 openings reduce to 5 canonical classes under D3 —
is it worth searching for a rule rooted at each class separately? (P1 chooses
the opening, so a strategy only needs ONE class to compress.)

Setup: partition the Phase-1 nodes (plies 2/4) by the orbit of the +1 cell
(reps 0={0,15,20} corner, 1={1,2,10,14,16,19}, 3={3,5,6,9,17,18},
4={4,11,13}, 7={7,8,12} center-adjacent interior); per-class v3 feature
ceiling + class-specialized trees, same policy semantics as Phase 3b.
Script: `scratchpad/per_opening_trees.py` → `per_opening_results.json`.

| class (rep) | nodes | v3-impossible | depth-5 | unbounded (leaves) |
|---|---|---|---|---|
| 0 corner | 3,053 | 3 | 95.1% | 98.85% (3,247) |
| 1 | 5,456 | 1 | 94.0% | 98.17% (5,089) |
| 3 | 5,366 | **0** | 94.0% | 97.76% (5,282) |
| 4 | 1,658 | **0** | 87.2% | 98.43% (2,629) |
| 7 | 1,388 | 1 | 93.2% | 96.97% (2,428) |

Findings:
- What per-opening rooting can't rescue is already settled: the pairing
  refutation was per-opening (all 21), and the 5 v3-impossible nodes are
  within-subtree (specialization doesn't split identical feature vectors).
- Specialization helps modestly on the book plies (unbounded ~97–98.9% per
  class vs 97.1% global) but NO class reaches 100% even unbounded, so no
  per-class tree meets the play criterion within plies 0–4.
- Classes 3 and 4 have ZERO feature-impossible nodes on plies 0–4: a
  legible-feature rule is not information-theoretically excluded there
  (unlike classes 0/1/7).
- Caveat discovered while checking: the decisive 26.1% ply-6 failure sweep
  covered only class-0 (corner) openings — all 5,648 audited sequences start
  at a corner. The ply-6 cliff has not been measured for classes 3/4.

Verdict: per-opening rooting doesn't change the headline (no class compresses
to a validated shallow rule on the book plies alone), but classes 3/4 are the
one avenue the study leaves open: a class-3 or class-4 specialized tree
validated on-policy through ply 4 and audited at its ply-6 frontier is the
remaining untested experiment.

## Study complete (2026-08-07)

Artifacts:
- `docs/strategy-compression-report.md` — final writeup (Phase 5).
- `black-hole-go/cmd/rule_validate` — exact play-validation harness
  (rule vs all P2 play, memoized min-margin DFS).
- `black-hole-go/cmd/value_position` — root-value-only exact solver with
  worker pool and streaming output.
- scratchpad: `phase1_targets.json` (labeled target), `features.py` (38
  legible features), `phase3a_*` (pairing refutation), `phase3b_results.json`
  (tree curves), `v3_impossible_nodes.json` (feature-ceiling exhibits),
  `ply7_values.jsonl` (5,648 exact ply-6 audits), `tree_d5/d12.json`
  (exported rules).

## Follow-up (2026-09-30) — opening maps, P2 mistakes, endgame arithmetic

Results written up in the report's addendum. Methods and caveats:

**Nightmare emulation.** Read from `black-hole-ts/src/ModelLoader.tsx`
(`book-nightmare`):
- In the book: take the book-optimal moves; if every child is in the book,
  keep the ones that leave the opponent the fewest optimal replies.
- If any child is missing (ply 5 → 6): pick uniformly among the optimal moves.
- Past the book: the exact solver's move.

Emulated in Go against `opening-book/book_v3.jsonl`, the local pre-merged
copy that includes ply 5 (432,272 entries). The solver phase used
`GetBestMove` with **no time limits**; the app uses win/draw/limit =
10/20/30 s, so in the browser it can occasionally take a different winning
move.

**Runs** (scratchpad tools; not committed):
- `nm/`: deterministic lowest-index tie-breaks, 73 games. Its corner-heavy
  endings (23%) turned out to be an artifact of that tie-break.
- `nm2/`: random ties everywhere, 20 games × 73 positions = 1,460. In the
  solver phase every optimal move was enumerated by testing each child
  with a (v−1, v+1) window. That needs `Minimax` with an unexported
  `searchState`, so the tool builds against a copy of `pkg/blackhole` plus a
  small `OptimalMoves` helper instead of editing the repo. About 12 s per
  game at 8 workers, TT_BITS=28.
- `nm3`: the 7 P2-mistake positions, every +2 reply (13 cells × 20 games)
  and every +1 reply (98 cells × 4 games), 652 games. The first run hit the
  background time limit at 475 games; the missing 177 +2 games were rerun
  with seed 2 and combined.
- Every game in all three runs ended on its book/solver value.

**Opening maps**: the book's ply-1 and ply-2 entries, re-oriented to each
prefix with the D3 permutations of barycentric coordinates. For the 5-row
comparison: `black-hole-ts/public/smallgame_book.jsonl`, ply-1 entries.

**Negative results** (all on the `nm3` games):
- Mirror response under each of the 5 non-identity symmetries: 0.35–0.56
  of 9 per game for +2 replies, the same as for +1 replies (chance level).
- Nearest-seed zones from (P1's 1, P2's 1, P1's 2): the only 7/7
  difference, "the hole ends in the tie zone less often", disappears per
  cell (8% vs 10%). It just reflects the tie zone being smaller after a
  far-edge reply.

**Endgame numbers game.**
- A memoized Python minimax over (empty cell → score) states, with the
  signed next piece set by ply. Validated against the final score of every
  saved game from ply 18 back to ply 14 (2,112/2,112 each) and 50 sampled
  games from ply 12.
- Heuristic fits: the weights for "cell score + w·(empty neighbors)" and
  "+ w₂·(mean score of empty neighbors)" were grid-searched on even-indexed
  positions and tested on odd-indexed ones. Rates are for exactly
  optimal moves; losses are in points against exact play.
- The fitted weights point the same way for both players at every depth
  (+8/+5 for P1 to move, −5 for P2, in P1-margin units): both avoid filling
  cells that touch many empty cells.

**Open question**: why the specific P2 first moves in the report's
addendum B are mistakes. The next step is solving with the hole pinned to
each cell; exact solves from ply 3 are expensive, so start from sampled
ply 5–6 positions.

### Game phases (2026-09-30)

Report addendum E. Question: at which ply does "fill the opponent's
cheapest hole" overtake "take an empty corner"?

- **Data.** Plies 2–4 from the book (every position), ply 5 from the
  pre-merged local book (406,920 entries), plies 6–8 from the existing
  `opening-book/gap-labels/` files, and plies 10–18 from a new
  `cmd/gap_label` run: 8 processes × 400 games, seeds 300000 + 10000·i,
  `-sims 50`, `TT_BITS=24`, 3,200 distinct positions per ply (dedupe hit
  rate 0%). Saved locally as `opening-book/gap-labels/gap_ply10-18_3200.jsonl`
  (gitignored, like the other gap labels). Sampling took 20 min; labeling
  took under a minute per process.
- **Ops note.** A first attempt with the default `TT_BITS=28` (about 4 GB
  per process) and ply 9 included stalled in labeling for over 90 minutes:
  8 processes on a 32 GB machine swap. Nothing was saved, because
  `gap_label` only writes at the end. There is no ply-9 data.
- **Features** (for the side to move): empty corner; the cell(s) where the
  hole would currently cost the opponent least (D's cell score, min for P1,
  max for P2); touching the opponent's lowest piece that can still touch the
  hole; completing the ring around one's own or an opponent's piece; fewest
  empty neighbors. "Keeps the value" means the move's exact score equals the
  position's value, even if the position itself was already off the game
  value.
- **Caveat.** Positions from plies 6 on are net-guided self-play samples,
  not uniform. The lifts are marginal rates, not a policy. The head-to-head
  subset shrinks with depth (n = 2,172 at ply 10, 499 at ply 18) as corners
  fill.
- Analysis script: scratchpad only, not committed (like the earlier
  follow-up tools).

### Phase bot (2026-09-30)

Report addendum F. Code: `cmd/strat_curve/phasebot.go` (strategies `phase`,
`random`, `perfect`), `match.go` (command), `phasebot_test.go` (corner opening,
cheapest-hole rule, exact endgame against `Value`).

- **Choosing the rules.** Before any Go, candidate rules were scored on the
  labeled positions (book plies 2–5, gap labels 6–18) by the mean exact
  points lost by the chosen move, averaged over ties. The sum over plies
  2–18 (excluding 9) was: random 40.8, corner/ring alone 26.9, cheapest hole
  alone 18.8, phase 18.0. Corner/ring loses fewer points than cheapest hole
  through ply 10 (1.05 against 1.13), so the first Go default was switch 11.
  Play against `perfect` favored 10 (and 8), so 10 is the default.
- **`perfect`.** Uses the book through ply 5. Past it, the player gets the
  value once with `FastValue`, then tests children in a seeded random order
  with a (v−1, v+1) window and plays the first that matches. Cost: about
  15 s per game single-threaded, dominated by plies 6–8.
- **Runs.** `match -n 150` against `perfect` and `-n 300` for bot-vs-bot,
  base seed 1, 10 workers, `TT_BITS` default (26). Game records:
  scratchpad only.
- **Statistics.** Margin SD is about 1.5–2 points against `perfect`, so the
  standard error is about 0.15 per 150-game cell. The switch-8/10/11/13
  differences at P2 (≤0.2) are noise; the P1 gap between 10 and 11 (0.44)
  is about three standard errors.

### Phase bot holes (2026-10-01)

Report addendum G. Code: `cmd/strat_curve/blame.go` (command `blame`),
`phasebot.go` (options `switch1`, `switch2`, `expose`; new default
`switch1=6,switch2=10,expose=1,tail=4`), `phasebot_test.go`.

- **Blame.** `blame -a phase:switch=10,expose=0 -n 150` (base seed 1):
  each bot move gets FastValue before and after, plus every equally ranked
  candidate, so the per-move losses add up to the game's shortfall.
- **Screening.** Rule variants were first scored on the gap labels (plies
  6–8, 10–18). The exposure term cut midgame loss there by about a third
  for both seats, but the P2 gain didn't hold in play. Re-fitting on
  on-policy positions (the children of every bot position at plies 10–16
  in the blame games, 12,101 exact solves; then P2's positions at plies
  7–15 from three bots' games, 11,648 solves) showed the P1/P2 split.
- **Weights.** On-policy, P1's best exposure weight was ½–1 (sum over
  plies 10–16 of 0.99 against 1.23 at weight 0); in play, weight 1 with the
  switch at 6 was as good as anything tried. P2 variants tried: exposure
  weights −1 to 1.5, weighting own against opponent pieces (β 0–1),
  splitting the empty group (components, isolated cells), one-ply
  lookahead, and the earlier single features.
- **Equivalence.** The new default reproduces the tested hybrid game for
  game (head-to-head against `phase:switch=10,expose=0`: 109/1/190 as P1,
  222/14/64 as P2), so the P1 numbers against `perfect` and `noisy:20` come
  from that run. The TS port matches the Go candidates in 2,000 random
  positions (seed 11).
- **Statistics.** Same SE as before (about 0.15 per 150-game cell against
  `perfect`). The P1 gain against `perfect` (0.28) is about two SE; the
  Easy and head-to-head gains are larger.
- Analysis scripts and game records: scratchpad only.

