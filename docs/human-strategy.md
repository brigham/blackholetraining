# A hand strategy for Black Hole, with the evidence

A strategy a person can play at the board for the 6-row game, and the
measurements behind each part of it. It replaces the "Human-Playable Field
Guide" that was §7 of `rulebot_strategy_guide.md`: that guide was derived from
RuleBot but never measured itself, and it turns out to lose about twice as many
points as first player as the rule below.

Everything here was measured with `black-hole-go/cmd/strat_curve` on
2026-11-11. Commands are at the end.

## The strategy

One rule, both seats, every move:

> **Play the quietest cell: the empty cell that touches the fewest other empty
> cells. If several are equally quiet, take the one that would be your worst
> hole.**

"Your worst hole" needs one number per tied cell. The **hole value** of an empty
cell is (the opponent's points touching it) − (your points touching it): your
margin if the game ended with that cell as the hole. The worst hole is the
lowest value.

What follows from the rule without being a separate rule:

- **First move: a corner.** On the empty board a corner touches 2 cells, an edge
  cell 4, an interior cell 6.
- **A cell touching no empty cells is always first choice.** A piece there can
  never touch the hole.
- **There is no separate endgame.** The rule runs to the last move. With two
  cells left it is exact on its own (both cells are equally quiet, so the
  tie-break picks the hole).

You only do arithmetic for the tied cells, usually two to four of them, and
never for the whole board.

### What it looks like on the board

A cell is quiet when its neighbours are already filled or off the board, so
the rule packs pieces against the edges and against any pieces already placed,
the opponent's as much as your own:

- **The first few moves spread out.** A corner touches only two cells, so the
  first three pieces go to the three corners.
- **Then play grows along the edges.** An edge cell next to a filled corner
  touches three empty cells, and one between two filled cells touches two. Both
  beat an interior cell, which touches up to six.
- **Then it fills inward.** Each piece is tucked into a pocket beside what is
  already there, and the empty cells shrink as one clump toward the middle.

So the picture is "fill from the outside in", not "build your own group". The
tie-break adds a mild lean toward your own pieces: your worst hole is the cell
touching the most of your points and the fewest of the opponent's, so among
equally quiet cells you cover your own exposed pieces before theirs.

This description is read off how the rule works; bunching was not measured as
a statistic of its own. It agrees with `strategy-compression-report.md` D,
where the empty cells stay in one or two large groups under best play.

### Worked example

Blue (second player) to place its 5. Every empty cell is marked
(empty neighbours | Blue's hole value).

```
                      B1
                (1|+5)    R5
            (3|+1)    R1    (1|+10)
        (3|+2)  (5|+1)  (4|+5)    R4
      R2    (3|+1)  (5|+3)  (5|+4)  (2|+1)
  B2      B4      R3    (3|+3)  (3|-3)    B3
```

Two cells touch only one empty cell. Their hole values are +5 and +10, so the
rule plays the +5 cell (second row, left). The exact solver agrees: that is the
only move that keeps the position's value. Every other move loses 1 to 3 points,
including the cell with the worst hole value on the board (−3, bottom row),
which is the move the old guide's first rule would pick.

## How it was measured

- **Bots.** Each strategy is a bot in `strat_curve`: `hand` (the rule above),
  `field` (the old §7 guide, encoded as literally as its wording allows; see
  `fieldguide.go` for the reading of each sentence), `phase` (the phase bot of
  `strategy-compression-report.md` F–G, the best hand-sized bot the repo had).
- **Opponents.** `perfect` (an optimal move every time, chosen at random among
  optimal moves) and `noisy:20` (the web app's Easy opponent: a perfect move,
  except 20% of moves are a random other move). The 2026-11-14 section also
  uses `nightmare` (the app's Nightmare: among optimal moves, the one leaving
  the fewest value-keeping replies, through ply 4).
- **Metrics.** Against `perfect`: points lost per game against the game value
  (+1 for the first player, −1 for the second). Against `noisy:20`: mean final
  margin and win rate; the margin has a long tail because Easy's random moves
  sometimes cost it 20 points, so the win rate is the steadier number.
- **Error bars** are one standard error of the mean.
- **Bot against bot.** Two rule bots are nearly deterministic against each
  other: 500 games of `hand` (as second player) against `field` contained 12
  distinct games. Head-to-head results below therefore start from a random
  first move for each side (`match -open 2`), 2,000 games per seat.
- **Positions with every move scored.** For the rule search, 13,491 distinct
  positions from bot games against both opponents had every legal move solved
  exactly (`blame` then `labelblame`). "Points lost" on these positions is the
  sum over plies of the mean exact loss of the rule's move, averaged over ties.

## Results

### Against perfect play

| strategy | first player: points lost | W / D / L | second player: points lost |
|---|---|---|---|
| **one rule (`hand`)** | **1.80 ± 0.06** | 0 / 239 / 161 | **3.36 ± 0.07** |
| old §7 guide (`field`) | 3.57 ± 0.17 | 7 / 153 / 240 | 3.55 ± 0.09 |
| old guide + exact last 4 cells | 2.13 ± 0.11 | 23 / 226 / 151 | 3.00 ± 0.08 |
| phase bot (exact last 4 cells) | 1.52 ± 0.06 | 7 / 276 / 117 | 3.20 ± 0.08 |
| random moves | 13.7 | 0 / 3 / 97 | 14.2 |

400 games as first player and 600 as second (400 for the old guide with an
exact endgame; 100 each for random). The second player loses every game against
perfect play, so only the margin is shown.

### Against the Easy opponent

| strategy | first player: mean margin | W / D / L | second player: mean margin | W / D / L |
|---|---|---|---|---|
| **one rule (`hand`)** | **+7.8 ± 0.5** | 53% / 28% / 19% | **+3.6 ± 0.3** | 47% / 2% / 50% |
| old §7 guide | +4.4 ± 0.4 | 48% / 17% / 36% | +3.2 ± 0.3 | 43% / 1% / 56% |
| old guide + exact last 4 cells | +5.8 ± 0.4 | 54% / 22% / 24% | +3.3 ± 0.3 | 43% / 3% / 54% |
| phase bot | +7.2 ± 0.4 | 58% / 25% / 16% | +3.2 ± 0.3 | 45% / 3% / 51% |
| random moves | −7.0 | 22% / 5% / 73% | −11.8 | 11% / 4% / 85% |

600 games as first player and 1,000 as second (random: 100 each).

### Head to head, random first move for each side

2,000 games per seat; the numbers are for `hand`.

| opponent | as first player: W / D / L, mean | as second player: W / D / L, mean |
|---|---|---|
| old §7 guide | 76% / 13% / 11%, +4.8 | 61% / 11% / 28%, +3.5 |
| old guide + exact last 4 cells | 57% / 15% / 29%, +1.7 | 61% / 11% / 28%, +3.0 |
| phase bot | 49% / 20% / 31%, +1.5 | 22% / 43% / 35%, 0.0 |
| random moves (no random opening, 1,000 games) | 98% wins, +21 | 98% wins, +17 |

### What the results say

- **First player: a large gain over the old guide.** Points lost to perfect
  play are halved (3.57 → 1.80), and against Easy the losses fall from 36% of
  games to 19%.
- **Second player: about the same strength as the old guide, with one rule
  instead of a three-phase checklist.** Against perfect play the difference (3.55 → 3.36) is
  within two standard errors. Against Easy the win rate goes from 43% to 47%
  (two standard errors). Head to head it wins 61% to 28%.
- **Against the phase bot it is a wash.** The phase bot is better as first
  player against perfect play (1.52 against 1.80); the one rule is ahead head
  to head as first player and level as second; against Easy they are within
  noise. The phase bot needs a hole value for every empty cell, a
  piece-times-neighbours sum, two phase switches and an exact four-cell endgame.
- **Nobody beats perfect play as second player, and no hand strategy found here
  gets under 3 points lost.** See "What a person can't do".

## Evidence for each part of the rule

### Quiet cells

A piece only counts if it ends up touching the hole, and it can only touch the
hole through a cell that is still empty. On the 10,951 labeled positions with
more than 4 empty cells (121,945 moves), how often a move keeps the position's
exact value, by the number of empty cells it touches:

| empty neighbours | 0 | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|---|
| first player: keeps the value | 80% | 63% | 64% | 71% | 64% | 42% | 32% |
| first player: mean points lost | 0.41 | 0.80 | 0.80 | 0.65 | 0.87 | 1.08 | 1.47 |

Relative to the other cells on the same board the signal is cleaner. A cell
that is among the quietest keeps the value 72% of the time for the first player
(0.45 points lost on average) against 57% for the rest (0.98); for the second
player 56% (0.72) against 48% (0.91).

### The tie-break

Ties are common, and how they are broken matters as much as the rule itself.
Among tied quietest cells, the worst-hole cell keeps the value 74% of the time
for the first player (0.39 lost) against 69% for the other tied cells (0.54);
for the second player 61% (0.62) against 50% (0.85).

In play, breaking ties at random instead:

| | first player | second player |
|---|---|---|
| points lost to perfect play (200 games) | 4.24 (from 1.80) | 5.35 (from 3.36) |
| against Easy (600 games, both with exact last 4 cells): mean margin, wins | +5.9, 48% (from +7.0, 55%) | +2.8, 41% (from +4.2, 48%) |

The other tie-breaks tried (board degree, number or sum of own or opposing
pieces touched) were all worse than the hole value on the labeled positions.
The two that came closest, "touch the fewest opposing points" and "touch the
most of your own points", are the two halves of the hole value.

### Why not plug the worst hole first

"Fill the hole that is worst for you" is the natural first instinct, the old
guide's Firefighter rule and the core of the phase bot. As the first key it is
worse than quiet-first:

- First player, worst hole first (ties to the quietest), exact last 4 cells:
  **2.76** points lost to perfect play against 1.71 for quiet-first under the
  same conditions (200 games each).
- Second player, worst hole first, exact last 4 cells, against Easy: **41%**
  wins, +2.4 ± 0.3, against 48%, +4.2 ± 0.3 for quiet-first with the same
  endgame (1,000 games each). Against perfect play the two are level (3.24 and
  3.32).

The reason is in the numbers game (`strategy-compression-report.md` D): a piece
makes every empty cell it touches worse for its owner by the piece's value.
Plugging one bad hole with a piece that touches three empty cells removes one
bad hole and worsens three others.

### No separate endgame

Replacing the last cells with exact play changes almost nothing for this rule:

| `hand` plus exact play in the last 4 cells | without | with |
|---|---|---|
| first player, points lost to perfect play | 1.80 ± 0.06 | 1.74 ± 0.06 |
| second player, points lost to perfect play | 3.36 ± 0.07 | 3.32 ± 0.07 |
| first player against Easy, mean margin | +7.8 ± 0.5 | +7.0 ± 0.4 |
| second player against Easy, mean margin | +3.6 ± 0.3 | +4.2 ± 0.3 |

That is not true of plug-first rules, which need the arithmetic: the old guide
goes from 3.57 to 2.13 as first player with an exact endgame, and
worst-hole-first as second player from 3.99 to 3.13.

### Where the old guide lost its points

`blame -a field -b perfect`, 150 games per seat, points lost per game by the
guide's own sections:

| section | first player | second player |
|---|---|---|
| opening corners (turns 1–2) | 0.00 | 0.06 |
| midgame checklist (turns 3–7) | 1.15 | 2.71 |
| "endgame funnel" (turns 8–10) | **2.46** | 0.90 |

"Identify your single best winning hole and fill the others" costs the first
player 1.38 points on its last move alone and 0.68 on the move before. The
anti-poison rule made no measurable difference (3.25 against 3.26 on the
labeled positions with and without it).

## Where the one rule loses its points

`blame -a hand`, 150 games per seat, points lost per move:

| first player's piece | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| against perfect play (total 1.71) | 0 | 0 | 0.03 | 0.18 | 0.28 | 0.35 | 0.48 | 0.23 | 0.09 | 0.07 |
| against Easy (total 4.75) | 0 | 0.04 | 0.10 | 0.31 | 0.35 | 0.89 | 0.57 | 0.77 | 0.98 | 0.73 |

| second player's piece | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| against perfect play (total 3.22) | 0 | 0.09 | 0.24 | 0.41 | 0.46 | 0.64 | 0.83 | 0.53 | 0.01 | 0 |
| against Easy (total 5.39) | 0 | 0.17 | 0.29 | 0.43 | 0.69 | 0.94 | 1.45 | 1.05 | 0.37 | 0 |

The loss is spread over the middle of the game, a quarter to a half point per
move against perfect play, and peaks at pieces 6 to 8 (11 to 6 empty cells).
There is no single move to fix.

## What did not help

Each of these was tested on the labeled positions and, where it looked
promising, in play. None beat the one rule by more than noise.

- **Weighted formulas.** 252 costs of the form
  4·hole + b·piece·open + c·(neighbours' hole values) + d·degree + o·open,
  which includes RuleBot's StepCost. For the first player the best was 0.15
  points per game better than the phase bot's hole + piece × open (1.99 against
  2.14); for the second player the best was 0.07 better than the plain worst
  hole (3.80 against 3.87). 4,989 positions, no held-out set, so these are upper
  bounds on the gain.
- **Short rule lists.** Every ordered list of up to three keys from 14 (18,228
  lists per seat), fitted on half of 4,025 positions and scored on the other
  half: nothing beat quiet-then-hole (first player) or hole-then-quiet (second
  player) by more than the 0.3-point gap between the two halves. The second
  player's choice between those two was then settled in play (above).
- **"The hole will be the middle cell."** If no two empty cells touched, the
  hole would be the median cell by hole value, since each side removes the cells
  on its bad side. Choosing moves by the median after one or two plies was no
  better (first player 2.04 points lost against 2.03 for the phase bot's rule;
  second 4.06 against 3.66; 3,183 positions). In the first player's favour, the
  exact value is typically 3 to 5 points above the median when the first player
  is to move and 0 to 2.5 above when the second is, with a spread of about 9
  points either way.
- **Saving safe cells for the big pieces.** Forbidding the second player's
  worst-hole rule from using cells that touch no empty cell changed nothing
  (3.74 against 3.73).
- **Thresholds.** "Plug the worst hole only if it is at least T points bad,
  otherwise play quiet" (the Firefighter rule with T = 1, 3, 5, 8) and "play the
  quietest cell among the holes within T points of the worst" were between the
  two pure rules, never better than quiet-first for the first player.
- **A late switch for the second player.** Quiet-first until 9 cells are empty,
  then worst-hole-first: 3.56 points lost to perfect play without an exact
  endgame (worse than 3.36). With the exact last 4 cells it is 2.96, and +4.0
  against Easy, about the same as the one rule there. It is the only variant
  that gained anything (0.4 points against perfect play, as second player, for
  the price of the four-cell calculation).
- **Reading out the top two candidates.** At 5 or 6 empty cells, solving the
  rule's best two moves exactly and playing the better one: second player 3.22
  against 3.32 against perfect play; +4.1 against +4.2 against Easy; nothing for
  the first player.
- **"Play far from the pieces" in the opening, a cue read off AlphaVoid's
  policy.** Right on 7 more points of ply-4 book positions, no better in play.
  See the next section.

## Cues from AlphaVoid's policy (2026-11-14)

Question: AlphaVoid (`weights/alphahole.bhn`, trained by self-play only, never
on the book) plays well from its raw policy alone. Does it know something a
hand rule could use?

### The raw policy against the one rule, on the book

The net's top move with no search, averaged over the six board symmetries,
against the one rule's choice (ties split evenly), on every book position at
plies 0–4 and 320 positions at ply 5. "Keeps" means the move keeps the
position's exact value.

| ply | positions | net keeps | one rule keeps | random move keeps |
|---|---|---|---|---|
| 2 | 73 | 84% | 85% | 62% |
| 3 | 1,333 | 82% | 66% | 47% |
| 4 | 23,940 | 79% | 66% | 41% |
| 5 | 320 | 69% | 58% | 36% |

At ply 4 the net does well exactly where the rule's cues can't tell the moves
apart:

- In 1,442 positions the rule's favourite cells (quietest, then worst hole)
  include both a winning and a losing cell. The net picks a winner among them
  75% of the time; chance is 50%.
- Across 85,076 pairs of cells with the same quietness and hole value but
  different values, the net ranks the better cell higher 80% of the time.
- In 7,503 positions (31%) every one of the rule's favourite cells loses value.
  The net still keeps the value in 56% of them.

It still fails the two known hard positions. In the trap from the field test
(first player in the top corner, second player at row 5 col 3, first player in
the bottom-left corner, second player at row 5 col 2; every quietest cell
draws), the net's five favourite moves all draw and the four winning moves rank
6th and later. In `strategy-compression-report.md`'s exhibit (line
[4, 0, 5, 1]) it prefers row 2 col 2 and corner 20, both draws, to the winning
corner 15.

### What the net is using

**Occlusion.** In the 1,204 positions where the rule's favourite cells mix
winners and losers and the net picks a winner, each piece was moved to every
other empty cell to see whether the net's preference for the winner over its
favourite loser flipped. It flipped for some move of some piece in 1,179 of
them (98%). No kind of piece dominates: moving one of the mover's or the
opponent's 1 or 2 flips the preference 9–21% of the time, and pieces nearer the
loser shift it most. The net weighs the whole position, not one landmark.

**A distance cue.** On the 3,592 winner/loser pairs the rule can't separate:

| cue | separates the pair | picks the winner |
|---|---|---|
| farthest from all pieces (sum of distances) | 94% | 70% |
| farthest from the opponent's pieces | 90% | 66% |
| farthest from the mover's own pieces | 88% | 67% |
| lower board degree | 47% | 69% |
| the net | 100% | 76% |

As a third key after quietness and hole value it changes book accuracy by
−0.9 to +1.4 points (plies 3–5): ties of this kind are only about 6% of
positions.

**Where quiet cells all lose.** At ply 4 (first player to move), in the 26% of
positions where no quietest cell keeps the value, 17% of the other cells do.
The ones that do are mostly corners (46% keep), cells 3 or more steps from every
piece (55%), and cells touching no opposing piece (22%); interior cells almost
never (4%). For the second player (plies 3 and 5) no feature reached more than
about 2× the base rate.

Used as the first key for the first player, "farthest from the pieces (capped at
3 steps), then the one rule" keeps the value in 89% of ply-2 and 73% of ply-4
book positions, against 85% and 66% for the one rule. For the second player the
same rule drops ply 5 from 57% to 37%.

### In play

Key `near` in `strat_curve` (distance to the nearest piece, capped at 3), first
player only, through a given ply, then back to the one rule
(`hand:p1=-near+open+hole,p1late=open+hole,late=L`, with L = 17, 15, 13 for
"through ply 2, 4, 6"). `nightmare` is the web app's Nightmare opponent
(optimal moves; among them the one that leaves the fewest replies keeping the
value), with that tie-break applied through ply 4 and `perfect` after it.
First player, 400 games against `perfect` and `nightmare`, 600 against Easy,
2,000 against `hand` as second player from a random first two moves:

| first player | vs perfect: points lost, W / D / L | vs Nightmare: W / D / L | vs Easy: mean margin | vs `hand`: W / D / L, mean |
|---|---|---|---|---|
| one rule | **1.80**, 0 / 239 / 161 | 0 / 386 / 14 | +7.8 ± 0.5 | 193 / 1750 / 57, +0.30 |
| far through ply 2 | 1.86, 0 / 232 / 168 | 0 / 400 / 0 | +7.9 ± 0.5 | 174 / 1786 / 40, +0.44 |
| far through ply 4 | 2.60, 13 / 245 / 142 | 0 / 400 / 0 | +8.0 ± 0.5 | 179 / 1629 / 192, −0.19 |
| far through ply 6 | 2.38, 24 / 258 / 118 | 0 / 306 / 94 | +6.5 ± 0.4 | 464 / 1293 / 243, +0.26 |

- **The book gain does not carry into games.** Through ply 4 or 6 the rule
  loses fewer games against perfect play but loses them by more (the worst
  tenth of games: −7 and −6 against −3), so it gives up more points. This is
  the fragility the phase bot showed with the opening book
  (`strategy-compression-report.md` F): better opening moves lead into
  positions the later rule plays worse.
- **Through ply 2 it is level** with the one rule, slightly ahead head to head
  (about two standard errors). That is the report's "keep your 2 away from the
  second player's piece", which the one rule mostly does already.
- **Nobody keeps the win against Nightmare.** The Nightmare column is thin
  evidence: both sides are nearly deterministic early, and the 400 games have 88
  distinct six-ply openings for the one rule and 12 for the "far" rules.

Verdict: the net knows more than the rule's two cues, about 25 points above
chance where they tie, but what it knows is spread over the whole board. The
one cue that reads off cleanly helps on the book and not in play. The one rule
stays the recommendation.

The policy probes (net against rule on the book, occlusion, cue and rule-key
tables) were Go programs over the book and are not committed; the matches are
reproduced below.

## What a person can't do

The points that remain are in exact calculation with 6 to 10 cells empty, which
is out of reach by hand:

- RuleBot's static formula with exact play from 6 empty cells loses 1.17 as
  first player and 2.98 as second (100 games each). Its two-reply search, which
  is exact from 8 empty cells, loses 1.66 as second player. Exact play from 11
  empty cells is the published RuleBot (0.41 and 0.86, not re-measured here).
- The rule's first choice is exactly optimal in 65–89% of the labeled positions
  for the first player, depending on the ply, and 42–88% for the second. Its
  best three candidates contain an optimal move in 83–94% and 73–93%. So the
  reading problem is mostly choosing among about three moves, but choosing needs
  the exact value of positions with 5 to 9 empty cells, and no shortcut for that
  was found here or in `strategy-compression-report.md` D.

## Reproducing

From `black-hole-go`, with the full local book for speed (the default book
works, more slowly) and a private value cache:

```sh
export BOOK=../opening-book/book_v3.jsonl.bak.20261018-075052 VAL_CACHE=/tmp/strat_curve_vals.bin
go build -o /tmp/sc ./cmd/strat_curve

/tmp/sc match -a hand  -b perfect  -n 400  -seed 23 -seats 1
/tmp/sc match -a hand  -b perfect  -n 600  -seed 23 -seats 2
/tmp/sc match -a hand  -b noisy:20 -n 600  -seed 23 -seats 1
/tmp/sc match -a hand  -b noisy:20 -n 1000 -seed 23 -seats 2
/tmp/sc match -a field -b perfect  -n 400  -seed 23 -seats 1     # the old guide; same for the other rows
/tmp/sc match -a hand  -b field    -n 2000 -seed 23 -open 2      # head to head
/tmp/sc blame -a hand  -b perfect  -n 150  -seed 31 > blame.jsonl
/tmp/sc labelblame -in blame.jsonl -out labeled.jsonl            # every move of every position solved

# Cues from AlphaVoid's policy: "far from the pieces" through ply 4 (late=17 / 13 for ply 2 / 6)
/tmp/sc match -a hand:p1=-near+open+hole,p1late=open+hole,late=15 -b perfect   -n 400  -seed 23 -seats 1
/tmp/sc match -a hand:p1=-near+open+hole,p1late=open+hole,late=15 -b nightmare -n 400  -seed 23 -seats 1
/tmp/sc match -a hand:p1=-near+open+hole,p1late=open+hole,late=15 -b noisy:20  -n 600  -seed 23 -seats 1
/tmp/sc match -a hand:p1=-near+open+hole,p1late=open+hole,late=15 -b hand      -n 2000 -seed 23 -seats 1 -open 2
```

Variants are options of `hand` (see `handbot.go`): `tail=4` (exact last 4
cells), `p1=hole+open` (worst hole first), `p1=open,p2=open` (random ties),
`p2late=hole+open,late=9` (late switch), `read=6,beam=2` (read out the top two).
`field:tail=4` is the old guide with an exact endgame.

The labeled-position analyses (formula grid, rule lists, median test) were
Python scripts over the `labelblame` output and are not committed.

## Caveats

- `field` is one reading of the old guide's prose. Its Firefighter threshold
  ("a big win for the opponent") was set to 3 points; thresholds 1, 5 and 8 were
  within 0.1 points of it for the first player on the labeled positions, and 1
  was best for the second.
- The Easy opponent is a model of a fallible player, not a person. Its mistakes
  are uniformly random moves; people's mistakes are not.
- All results are for the 6-row board.
- The web app's "Heuristic" opponent and StepCost overlay are unchanged; they
  still implement the phase bot and RuleBot's formula.
