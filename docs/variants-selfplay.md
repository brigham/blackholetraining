# Bigger boards: would self-play actually help?

Notes on two proposed Black Hole variants and whether AlphaZero-style self-play
makes sense for them. This is the sequel question to
[the MCTS journey](./mcts-journey.md): our self-play attempt *failed* on the
current 21-cell game, so the natural follow-up is "when would it succeed?"

## The two variants

**Variant A — taller triangle.** Add three more rows (7, 8, 9 cells) to the
6-row board. Same rules as today (single hole, same scoring), just bigger:

- 45 cells, 44 placements, pieces valued 1–22 per player.
- A root solve becomes effectively impossible without new techniques.

**Variant B — the diamond (two holes).** Reflect the 6-row triangle vertically
and add 5 rows (5, 4, 3, 2, 1 cells), forming a rhombus. The game ends with
**two** black holes; cells touching *either* hole are subtracted from the final
scores, with **no double counting** (a piece can only be sucked in once):

- 36 cells, 34 placements, pieces valued 1–17 per player.
- Also large enough that a full solve is nearly impossible.
- Deemed more fun — richer scoring, more interaction.

## The one number that decides it: the gap between the two oracles

Self-play earns its keep *only* where you have **no other way** to get a
value/policy target. On the current game we have exact ground truth at *both*
ends — the opening book (plies 0–5) and the exact solver (reaching back to
~15 empties). In a 21-cell game those two frontiers **touch**: there is no
un-oracled middle, so self-play could only overwrite known-exact positions with
noise. That is exactly why it regressed.

The key structural fact: **the solver's reach is measured in *empties*, not board
size.** Solving the last ~15 empties costs about the same whether the board has
21 cells or 45 — near the end, branching is just the number of remaining empties.
So the endgame frontier stays put at ~15 empties, and **every cell you add pushes
more of the game into an opening/midgame that no oracle can reach.** That
un-oracled region *is* the self-play region.

| | cells | placements | ~solver frontier | un-oracled "middle" | book? |
|---|---|---|---|---|---|
| Current (6-row) | 21 | 20 | ~15 empties → placement ~6 | **~0 plies** | yes (0–5) |
| **Variant A** (9-row) | 45 | 44 | ~15 empties → placement ~30 | **~30 plies** | no (root unsolvable) |
| **Variant B** (diamond) | 36 | 34 | ~15 empties → placement ~21 | **~21 plies** | no |

Both variants open a large middle with no ground truth — the canonical AlphaZero
setting, and the thing the current game lacks.

## Why these variants are a *good* self-play case, not just an okay one

Standard AlphaZero (Go, chess) is hard *because* its only signal is the final
win/loss, propagated back through a long noisy game — high-variance value
targets. Both variants keep something those games don't have: **an exact endgame
tablebase.** That changes the learning problem qualitatively. The self-play loop
becomes:

1. Play net-guided MCTS games from the root.
2. **Stop each game the moment it crosses the solver frontier (~15 empties)** —
   don't play to the end.
3. Call the exact solver at that truncation point and use its **exact value and
   exact best move** as the target, propagated back up the game.

That is "AlphaZero with a tablebase": value targets near the frontier are
*exact*, not noisy rollouts, and games are cheaper because they truncate ~15
plies early. You sit in the sweet spot *between* "fully solved" (current game) and
"unsolvable" (Go) — arguably the best case for the technique.

Note the inversion from the current game: before, the net's *opening* was its
strongest area (distilled from a perfect book) and there was nothing to learn.
In the variants, the region *nearest the solver* is strongest and the **opening
becomes the hardest, least certain part**, because it's furthest from any oracle
and only reachable by bootstrapping. You're no longer distilling perfection;
you're converging toward "as good as self-play gets."

## Variant A vs Variant B

**Variant A** is the *cheaper experiment* and the *harder game*:

- Rules barely change — same single-hole terminal and scoring. Bump the board
  size, regenerate adjacency, widen the observation planes (22 piece-values per
  player). The solver and rules "source of truth" mostly Just Work (45 cells
  still fits a uint64 mask).
- Keeps the full 6-fold triangular symmetry.
- But the un-oracled middle is ~30 plies and the state space is much larger →
  more self-play compute, slower convergence.

**Variant B** is *more work to build* but *better-shaped* for self-play — and
it's the more fun game:

- Needs real rule surgery in **every** copy of the model (Go, Python, board
  package, TS app, server): terminal at **2** empties, plus a scoring change
  (union of the two holes' neighborhoods, no double-count). The **endgame solver
  must be rewritten** for the two-hole terminal — non-trivial but doable; the
  search structure is unchanged, only the terminal test and eval move.
- Smaller un-oracled middle (~21 plies) and fewer cells → more of the game stays
  solver-reachable, with better anchoring. Easier to get working and to evaluate.
- Two holes make scoring richer / higher-variance / less degenerate — a *more
  interesting value function* to learn.
- Downside: the diamond's symmetry group is smaller than the triangle's (~order
  2–4 vs 6), so less augmentation leverage — though augmentation didn't help us
  anyway.

**Rule of thumb:** if the goal is "most fun game that's also the cleanest
self-play testbed," **B wins** despite the extra engineering. If the goal is
"fastest experiment to see self-play work at all," **A wins** because it's a
rules-trivial change.

## The technique to reach for first: an expanding frontier

Before (or instead of) full self-play, consider **expanding-frontier curriculum
learning**, which squeezes the endgame oracle for all it's worth:

1. Exactly solve a large batch of ~15-empty positions (cheap, exact).
2. Train the net to predict those exact values/policies.
3. Use the now-decent net to make MCTS reliably solve ~16, ~17, … empties,
   **pushing the exact frontier outward** and generating fresh exact-ish labels
   one ply deeper each round.
4. Repeat, marching the "known" boundary up toward the root.

This is a middle path between the pure-supervised approach that won on the
current game and pure self-play, and it maximally exploits the thing this game
has that Go doesn't. Full self-play with Dirichlet exploration is then the tool
for the *deep opening* the curriculum can't reach. In practice you'd combine
them.

## Honest caveats

- **Compute.** This is real AlphaZero now, not a one-shot supervised fit. The
  tablebase truncation makes it much cheaper than Go-style self-play, but you'll
  want batched GPU net-eval for generation (Python side), not the CPU Go forward
  pass shipped in WASM.
- **No provable-optimal opening anymore.** You trade "near-perfect distillation
  of a book" for "however good self-play converges to." Expected, but a real
  change in ceiling.
- **Carry the current-game lesson forward.** The failure mode was *noisy value
  targets overwriting good knowledge.* The fix here is exactly the
  tablebase-truncation above: use the solver's exact value at the frontier, keep
  exploration modest (don't over-crank temperature/Dirichlet, or `z` gets noisy),
  and don't play games to the bitter end when you can solve the tail exactly.
- **Variant B doubles the rules-consistency surface.** Every reimplementation of
  the model must agree on the two-hole terminal and scoring, and the standing
  warning about parallel game-model copies bites harder.

## Bottom line

Self-play makes real sense in **both** variants — precisely because they open an
un-oracled middle that the current game lacks — and both keep an exact endgame
oracle, which makes this one of the *friendlier* settings for AlphaZero rather
than a heroic one. Recommended path: build **Variant B** (more fun, smaller gap,
richer values) and start with the **expanding-frontier curriculum plus
tablebase-truncated self-play**, not vanilla AlphaZero.
