# Does the Black Hole first-player win compress into a human rule?

**Answer: no — and the failure is quantifiable at every level tried.**
The 6-row first-player win (by exactly 1, from every opening) does not reduce
to a pairing strategy, to any shallow decision rule over human-legible
features, or even to a large decision tree over those features. The evidence
below is exact (opening book + exact solver), not sampled. Running log with
methodology: `strategy-compression-log.md`.

## 1. The target (Phase 1)

"The strategy" was deliberately widened to its easiest form: at every P1 node
reachable while preserving the win (P2 unrestricted), output ANY move whose
exact game value stays ≥ +1. That target is:

- 1 node at ply 0 (all 21 openings acceptable), 73 at ply 2, 16,848 at ply 4;
- generous slack: the median ply-4 node has ~11 acceptable moves of ~17 legal —
  yet 117 nodes are singletons (exactly one saving move);
- ply-6 frontier: 2,838,832 canonical positions (all confirmed value ≥ 1).

## 2. Pairing / reflection: provably impossible (Phase 3a)

Shape tested: open at cell o, then always answer P2's last move m with σ(m).

- σ ∈ 6 dihedral symmetries: best case covers **65%** of forced decisions
  (openings on a mirror axis); interior openings ~53%. Failures are both
  "image occupied/axis" and value-losing replies.
- σ = *any* perfect matching on the 20 remaining cells (not just geometric):
  exhaustive backtracking with exact edge and pairwise-conflict constraints
  derived from the book shows **no valid matching exists for any of the 21
  openings**, already within plies 0–4. For the six interior openings
  {4,7,8,11,12,13} even the ply-2 constraints alone are unsatisfiable.

This is the cleanest negative: Black Hole's P1 win is structurally NOT a
mirror/pairing argument, unlike the classic pairing-strategy games.

## 3. Legible features hit a hard ceiling (Phases 2–3b)

38 one-sentence features per (state, value, cell) — cell role (degree, orbit,
axis, corner/edge distance), neighborhood composition (counts/sums/extremes by
owner), sealing effects (which tokens the move locks in, both sides),
exposure after the move (at-risk sums/counts/min-openness), opponent's best
immediate seal, and graph distances to key tokens.

| rule | size | book coverage (plies 0–4) | play verdict |
|---|---|---|---|
| max-degree heuristic | 1 line | 86.5% | loses; worst-case margin **−24** (exact DFS vs all P2, opening 0) |
| tree, depth 3 | 8 leaves | 91.2% | fails |
| tree, depth 5 | 32 leaves | 93.0% | plays a LOSING move at ply 2 (on-policy, 15/254 decisions) |
| tree, depth 12 | 2,231 leaves | 95.8% | plays losing moves at ply 4 (5/380) |
| tree, unbounded | 10,414 leaves | 97.1% | survives plies 0–4, then loses the win at **26.1%** of its own ply-6 decisions (1,475/5,648, exact solver) |
| ANY rule over all 38 features | ∞ | **≤ 99.97%** | impossible: see below |

The ceiling is information-theoretic, not a fitting failure: at 96 nodes (v1/v2
features) / 5 nodes (v3), *every* candidate class of moves contains a losing
move with a bit-identical feature vector. Exhibit: after 1.(0) e.g. line
[-1@0, -2@1, +1@4, +2@5] (all four pieces clustered at the top), corners 15
and 20 are indistinguishable by every local and distance feature — corner 15
keeps the win, corner 20 concedes the draw. The saving information is global
board geometry that no single-sentence cue expresses.

## 4. The incompressibility numbers (Phase 5)

- Minimum tree size for 100% coverage of JUST plies 0–4, given the raw board
  (memorization allowed): **~61,000 leaves** (≈3.6 per decision node; a
  lookup table). 18k leaves still miss 0.7% of nodes.
- Those plies are <1% of the strategy: the ply-6 frontier alone is 2.84M
  positions, and the only rule that memorized plies 0–4 fails 26% of the time
  there. Extrapolating the observed growth, a play-complete "rule" is
  effectively the opening book plus solver — i.e., the strategy does not
  compress below memorization scale under any representation tested.
- P1's margin is 1 point in a ±ScoreLimit game: the win has zero slack, which
  is *why* locally-identical moves diverge and legible cues saturate at ~93%.

## 5. What the cues ARE worth (usable heuristic set)

Feature-importance ranking (trees at depth 8–10, stable across feature sets):

1. **edge_dist / degree** (dominant, ~0.6–0.9): play inward; interior > edge > corner.
2. **nbr_empty_deg** (~0.14): prefer cells whose empty neighbors are themselves
   well-connected (keeps sealing options open).
3. **my_min_open / opp_min_open**: don't leave any of your tokens one empty
   neighbor away from hole-adjacency you don't control; push the opponent into
   that state.
4. **dist_my_near / dist_my_max**: stay near your own group, especially your
   largest at-risk token.
5. **opp_gain_next**: avoid moves that hand the opponent a large immediate seal.
6. **sum_mine_nbrs / sum_opp_nbrs**: prefer neighborhoods where your value-sum
   at risk is smaller than theirs.

This plays a decent *game* (93% of book decisions right) — it is a coaching
heuristic, not a strategy: against exact play it eventually loses the
1-point win in every configuration tried, and against adversarial play the
naive version of cue #1 alone is worth −24.

## 6. Caveats

- "Provably" applies fully to the pairing family (exhaustive within the solved
  book plies — a strategy failing there fails, period) and to the feature
  ceiling (a counting argument over the labeled target). The tree results are
  empirical but validated by play against the exact solver, per the study's
  success criterion.
- All rule play was deterministic with fixed tie-breaks; results are exact
  worst-case over all P2 replies where stated (memoized DFS, canonical-hash
  dedup), on-policy exhaustive elsewhere.
- Book integrity: 25 canonical ply-5 positions are absent from the ply-5 task
  shards (`opening-book/results/`, and hence from any merged book); all 25
  re-solved exactly — every value is +1, so the Phase-1 closure invariant
  holds with no gaps. Positions and values: `docs/opening-book-gap-ply5.jsonl`
  (11 with full per-move scores, 14 root-value-only).
- Worst-case margin distributions per opening were computed exactly only for
  the degree heuristic (opening 0: −24); the equivalent multi-opening runs for
  the tree rules were repeatedly killed by the environment (multi-GB memoized
  search) and were dropped as redundant — those rules are already refuted by
  exact on-policy play (§3), which is the stronger and cheaper test.

## Verdict

The first-player win in 6-row Black Hole is **empirically incompressible**:
no pairing strategy exists (exact refutation); no rule over one-sentence
features can exceed 99.97% of even the first five plies (exact ceiling), and
the best 10k-leaf approximation fails 26% of its reachable decisions
immediately beyond its training data. Holding the 1-point win requires
position-exact knowledge at (at minimum) tens of thousands of decision points
— the strategy card for this game is the opening book itself.

---

## Addendum (2026-09-30): what *does* compress — opening maps and endgame arithmetic

The verdict above stands: the full strategy doesn't compress. This follow-up
looks for narrower rules a person can use, at the two ends of the game.
Methods and data: `strategy-compression-log.md`, "Follow-up (2026-09-30)".

Notation: cells are (row, col), row 0 = apex; index = row·(row+1)/2 + col.
The **interior** is the six cells that don't touch the edge:
(2,1), (3,1), (3,2), (4,1), (4,2), (4,3) = indices {4, 7, 8, 11, 12, 13}.

### A. P1's second move: count your interior pieces (exact, book)

There are **73** symmetry-distinct positions after one piece each
((21·20 + 3·6) / 6 by Burnside; the book's ply-2 layer has 73 entries). For
each one, the book's per-move scores for P1's second piece give the
W/D/L-with-margins map the app shows as solver hints. Across all 73 maps
(1,387 cells) there are **no losing cells**: 947 are +1, 427 draw and 13 are +2.

What decides a cell is how many of P1's two pieces (the opening piece plus
the candidate cell) are in the interior:

| P1 pieces in the interior | cells | draw | +1 | +2 |
|---|---|---|---|---|
| 0 | 679 | **3%** | 95% | 13 |
| 1 | 604 | **50%** | 50% | 0 |
| 2 | 104 | **98%** | 2 cells | 0 |

The only exceptions to "both inside draws" are cells 4 and 13 after the
line [7, 9]. With exactly one P1 piece inside, P2's piece matters: the draw
rate is 36% if P2's piece is on the edge and 85% if it's in the interior.

**Rule: keep your 1 and your 2 on the edge.** This contradicts §5 cue #1
("play inward") for these two pieces. §5 ranks features by importance,
pooled over plies 0–4. It doesn't give a direction for any one ply, and
for P1's first two pieces the exact direction is outward.

### B. P2's first-move mistakes (exact, book)

Every P1 opening is worth exactly +1, but only some let P2 go wrong on its
first move (to +2):

```
Corner opening (0)                 Middle-of-edge opening (3)
          R1                                 .
         .  .                              .   .
        .  .  .                          R1  .   .
      ** ** ** **                       .   .   .  **
      .  .  .  .  .                    .   .  **  .   .
     .  .  .  .  .  .                 .   .  **  **  .   .
```

| P1 opening (orbit rep) | P2 replies that give +2 | P1's 2nd-move cells that only draw |
|---|---|---|
| corner (0) | 4 / 20: all of row 3 | 12% |
| next to a corner (1) | 1 / 20: (4,2) | 21% |
| middle of an edge (3) | 4 / 20: (3,3), (4,2), (5,2), (5,3) | 22% |
| interior (4 or 7) | **0 / 20** | 54–61% |

An interior opening leaves P2 no way to go wrong, and it makes P1's own
second move harder, since most cells only draw. **A corner opening gives P2 the
most chances to go wrong and keeps P1's follow-up safest.** The pattern
is specific to the 6-row board: the solved 5-row game's P2-mistake map
has no such structure, and there even interior openings leave P2 chances to go wrong.

**How P1 cashes in the extra point.** All 13 +2 replies are edge cells that
touch neither first piece, usually 3 or more steps from P2's piece; 7 of
them are corners. In 652 best-play games from these positions (+2 replies
against +1 replies from the same boards), P1 keeps away from P2's misplaced
piece:

| | after a +2 reply | after a +1 reply | positions agreeing |
|---|---|---|---|
| P1's 3 touches P2's 1 | 0% | 11% | 7/7 |
| P1's 4 touches P2's 1 | 10% | 19% | 6/7 |
| P1's 4 in the interior | 3% | 17% | 7/7 |

Nothing else about the endings is distinctive: where the hole lands, which
pieces touch it and zone statistics all look the same in both groups. P1
doesn't mirror P2 either (consistent with §2). *Why* these particular
cells are mistakes is still open. The obvious next experiment is solving
with the hole pinned to each cell, to see which hole locations the mistake
opens up for P1.

### C. How best-play games end (sampled, Nightmare-style play)

1,460 games (20 from each of the 73 positions), both sides playing
Nightmare's book rules then the exact solver, with ties broken at random:

- **Every game ended on its exact value.** Endings vary a lot: 20 games
  from one position usually produce 16–20 different sets of pieces around
  the hole.
- **The hole avoids corners:** 3.6% of games, against 14% if it landed
  anywhere at random (0.25×). Interior cells get the hole most often,
  about 6× more per cell than corners. Corners are filled earliest (average
  ply 7.5 against about 10 for other cells), so they're gone before the hole
  is decided.
- **P2's 10 touches the hole in 62% of games.** That happens exactly when
  the last two empty cells are adjacent (see D).
- Caution for future sampling: breaking ties by lowest cell index put 23%
  of holes in corners, an artifact of that rule. Sample with random ties.

### D. Endgame arithmetic (exact)

**Cell score:** for an empty cell X, s(X) = (sum of P2's pieces touching X)
− (sum of P1's pieces touching X), counting filled cells only. This is P1's
margin if X ends up as the hole.

**The endgame is a numbers game on the empty cells.** A move erases one
empty cell. It adds the piece's value to each empty neighbor's score if P2
placed it, and subtracts it if P1 did. The last cell's number is the final
margin. This matched the exact solver in every test: 2,112 saved games from
3–7 empty cells, and 50 from 9 empty cells. An empty cell with no empty
neighbors has a fixed score.

**Last move (2 empty cells, P2's 10):**
pair value(A, B) = min(s(A), s(B)) + (10 if A and B are adjacent, else 0).
P2 leaves the cell with the lower score as the hole. When the two cells are
adjacent the 10 touches the hole either way, so it can't change the choice.

**Ply 18 (3 empty cells, P1's 10):** for each candidate X, subtract 10 from
the score of each remaining empty cell touching X, take the pair value of
the two left, and play the X with the highest value. This is exact. Plain
"fill the opponent's best hole" is wrong here 30% of the time, costing
3.5 points on average.

**Ply 17 (4 empty cells, P2's 9):** try each move and each reply, then apply
the 3-cell rule: about 12 small sums, exact, a minute or two on paper.

**5 or more empty cells: no single-glance rule found.** Best move rate and
average points lost:

| empty cells | fill the opponent's best hole | best fitted adjusted score |
|---|---|---|
| 5 | 68%, loses 1.74 | 72%, loses 1.08 |
| 6 | 65%, loses 1.00 | 67%, loses 0.72 |
| 7 | 58%, loses 1.18 | 61%, loses 0.90 |

The misses average about a point, and the game is usually decided by one.
Trying each move with elimination afterwards, or each move plus one reply,
does no better. Even the three most extreme cells by score miss every
optimal move in 8–18% of positions. The reason is that under best play the
empty cells stay in one or two large groups (a group of 4 or 5 in 44% of
5-empty positions). Each remaining big piece (7–10) shifts several
neighbors' scores by more than the gaps between them.

The one consistent signal in the fits: **prefer filling cells on the
outside of the empty group.** Your piece counts against you at the hole, so
a piece touching several empty cells touches several possible holes. This
cuts the average loss by 30–40% but doesn't make play exact. It's also why
the empty cells stay clumped under best play.

### E. Where the midgame starts (exact, sampled)

Two move rules compete through the game: **take an empty corner** (or
complete the ring around a piece so it can never touch the hole), and
**fill the opponent's cheapest hole**, the empty cell with the best score
for the opponent right now (D's cell score). The midgame is where the
second rule takes over.

Data: the book at plies 2–5, the existing gap labels at plies 6–8, and
3,200 new self-play positions per ply at plies 10–18, every move scored
exactly. "Lift" is how much likelier a move of that kind keeps the exact
value than an average move. The head-to-head columns use only positions
where an empty corner exists and no corner is a cheapest hole: the share
where some corner keeps the value against the share where some
cheapest-hole cell does.

| ply (P1 to move) | empty cells | corner lift | cheapest-hole lift | head-to-head corner / hole |
|---|---|---|---|---|
| 2 | 19 | 1.41 | 0.95 | 94% / 68% |
| 4 | 17 | 1.64 | 1.02 | 83% / 53% |
| 6 | 15 | 1.66 | 1.20 | 71% / 50% |
| 8 | 13 | 1.51 | 1.38 | 62% / 52% |
| 10 | 11 | 1.41 | 1.43 | **52% / 50%** |
| 12 | 9 | 1.36 | 1.53 | 50% / 55% |
| 14 | 7 | 1.30 | 1.67 | 46% / 60% |
| 16 | 5 | 1.37 | 1.86 | 46% / 70% |
| 18 | 3 | 1.13 | 1.85 | 23% / 68% |

P2 crosses at the same point: corners lead at ply 7 (56% / 48%) and trail
from ply 11 (47% / 55%). Completing a ring around one's *own* piece stays
useful all game (lift 1.2–1.5); completing one around the opponent's
fades to nothing by ply 13.

"Play next to the opponent's lowest piece" (tested with the lowest piece
that can still touch the hole) is flat at every ply, 0.81 at ply 2 and
0.96–1.02 from ply 6 on. Where it looks right in play, it's because the
opponent's cheapest hole is usually next to their low pieces.

**Phases, by which rule works:**

| phase | plies | empty cells | guide |
|---|---|---|---|
| Opening | 0–5 | 21–16 | the book (the memorized repertoire covers P1 through ply 4) |
| Early game | 6–9 | 15–12 | take corners and complete rings around your pieces |
| Midgame | 10–16 | 11–5 | fill the opponent's cheapest hole; the rule strengthens each ply |
| Endgame | 17–19 | 4–2 | exact arithmetic (D) |

Neither rule is a strategy: at best a rule-following move keeps the value
about 60–70% of the time, against a base rate of about 35%.

### F. A phase bot

`strat_curve` strategy `phase` (`black-hole-go/cmd/strat_curve/phasebot.go`)
plays the phase rules from E. (This section describes the first version,
now `phase:switch=10,expose=0`; G changes P1's rules and the default.)

1. Before ply 10, take an empty corner. Otherwise complete the ring around
   one of your own pieces. Break ties by the fewest empty neighbors.
2. From ply 10, fill the opponent's cheapest hole, with the same tie-break.
3. With 4 or fewer empty cells, play exactly.

Options: `switch=N` (the ply where rule 2 starts; `switch1`/`switch2` set
one seat), `expose=N` (G), `tail=N` (empty cells solved exactly), `book=1`
(play book-optimal moves through ply 5).

Results, 150 games per seat against a perfect player (random among optimal
moves), and 300 per seat against the baselines. "Points lost" is the mean
shortfall against the game value (+1 for P1, −1 for P2).

| bot | points lost as P1 | as P2 | P1 W/D/L |
|---|---|---|---|
| phase, switch 10 (default) | **1.89** | **3.11** | 6/101/43 |
| phase, switch 8 | 1.87 | 3.06 | 8/93/49 |
| phase, switch 11 | 2.33 | 3.11 | 3/78/69 |
| phase, switch 13 | 2.07 | 3.29 | 0/87/63 |
| phase, no exact endgame (tail 0) | 3.82 | 4.15 | 2/46/102 |
| phase + opening book | 2.27 | 3.35 | 15/66/69 |
| reading order (`first`) | 4.36 | 6.51 | 0/53/97 |
| max degree | 10.15 | 10.09 | 0/19/131 |
| random | 13.23 | 13.45 | 0/9/141 |

Against the baselines (switch 11), the phase bot's mean margin is +18
against random, +6 to +7 against reading order and +10 to +15 against max
degree, winning 288–300 of 300 games against random and degree as either
seat.

Findings:

- **About 5 points per game behind perfect play over both seats**, against
  11 for reading order and 20 for max degree. It holds P1 to a draw or
  better 71% of the time with switch 10, and never beats a perfect P2.
- **The exact endgame is worth 1–2 points**, the largest single component.
- **The switch ply barely matters between 8 and 10.** Later is worse.
- **The opening book adds nothing for this bot.** Against perfect play it
  scores the same. Against the plain bot it does *worse* as P1
  (mean −3.5 against −1.2 without the book): book moves assume perfect
  follow-up and lead into positions the bot's own rules then mishandle.
  This is the fragility question from earlier, seen in play.
- **In bot-versus-bot games, P2 wins** by about 1 to 2 points with either
  switch ply. The bot's P1 losses are mostly self-inflicted in the midgame.
- **Against the app's Easy opponent** (emulated as `noisy:20`: a perfect
  move, except 20% of moves are random other moves; 100 games per seat),
  the phase bot wins 47 and loses 27 as P1, and wins 46 and loses 53 as P2.
  Its mean margin is +5.8 and +4.0, because Easy's random moves
  occasionally cost 20+ points, while its median result is 0 and −1.

**In the web app** the bot is the "Heuristic" difficulty, between Easy and
Medium: `black-hole-ts/src/phaseBot.ts`, a straight port (with G's P1 rule)
that returns the same candidate moves as the Go bot in 2,000 random
positions across all plies. It needs no solver or book download; the exact
endgame is a brute-force search over at most 4 empty cells.

### G. Where the phase bot loses points, and a fix for P1 (exact, sampled)

`strat_curve blame` plays the bot against `perfect` and scores every bot
move exactly. Points lost per game by the rule that chose the move (150
games per seat, the F bot):

| rule | as P1 | as P2 |
|---|---|---|
| empty corner | 0.08 | 0.32 |
| complete own ring, or fallback | 0.55 | 1.00 |
| **cheapest hole** | **1.25** | **1.79** |
| exact endgame | 0 | 0 |

The midgame rule is two-thirds of the loss. For P2 it is only a little
better than chance in the positions P2 actually reaches: 1.80 points lost
over plies 11–15 against 2.52 for a random move.

**The hole in the rule: your own piece.** Filling the opponent's cheapest
hole puts your piece next to the other empty cells, and it counts against
you at each one (D). For P1 the fix is to charge for that:

> cost(X) = P1's margin if X were the hole + (P1's piece) × (empty
> neighbors of X); fill the cell with the lowest cost.

Ties go to the plain cheapest hole, then the fewest empty neighbors. The
same cost also works at plies 6–8 (on the labeled positions it loses 1.60
points over plies 6–8 against 2.03 for corners and rings), so P1 switches at
ply 6. This is the default `phase` bot now (`switch1=6, switch2=10,
expose=1`). Only P1 changed:

| P1 result | F bot | G bot |
|---|---|---|
| points lost vs perfect (150 games) | 1.89 | 1.61 |
| vs Easy (`noisy:20`, 150 games): W/D/L, mean, median | 73/37/40, +5.5, 0 | 84/35/31, +6.3, +4 |
| vs the F bot as P2 (300 games): W/L, mean | 57/229, −1.4 | 109/190, +0.2 |

Close variants (switch 0, 6 or 8; weight ½ or 1) all landed between 1.49
and 1.63 points lost against perfect, within noise of each other.

**Why P2 is different.** The same term makes P2 worse: 3.38 points lost
against 3.11. Summary card rule 5's "prefer the outside of the empty group"
held on the self-play sample for both seats, but on the positions the bots
actually reach it helps P1 only. P2 places the last piece, so keeping the
empty cells in one clump plays into P1's hands; a direct "split the empty
group" term, though, didn't help P2 either.

**What didn't work for P2.** On P2's real positions (1,260 positions at
plies 7–15, every move solved) no rule in the cell-score family beat the
cheapest hole by more than about 0.2 points per game. The best, "fill the
cell touching the fewest of P1's points", lost 2.97 against `perfect`
(against 3.11), but did worse against Easy (mean +2.2 against +4.0) and
against the F bot. A rule tuned against perfect play alone can lose to
weaker players, so changes are checked against all three opponents. P2's
ply 9, still under the early rules, costs about 0.57 per game; no
alternative beat it.

Two cautions for future rule fitting:

- **The self-play gap labels mislead for P2.** They favored the exposure
  term at every P2 ply, while on-policy positions disfavored it. Fit on
  positions the bot actually reaches against the intended opponent.
- **Perfect play is not the only benchmark.** The app's bot plays people.

### Summary card

(2026-11-11: a one-rule hand strategy, measured against this card's phase bot
and found about equal in strength, is in [`human-strategy.md`](human-strategy.md).)

1. Open in a corner; put your 2 on the edge, not touching P2's piece.
2. If P2's first piece lands in the middle band (the maps in B), answer on
   the far edge, usually a far corner, and keep your 3 and 4 away from it.
3. From 4 empty cells, compute exactly: cell scores, the pair value (with
   +10 when the last two cells are adjacent), then the 3- and 4-cell procedures.
4. Early on, prefer empty corners and completing rings around your own
   pieces (E): until ply 10 (11 empty cells) as P2, but only until ply 6 as
   P1.
5. After that, fill the opponent's best hole. As P1, count your own piece
   against each cell: add piece × empty neighbors to its score (G). Expect
   to lose a point sometimes, and more often as P2.
