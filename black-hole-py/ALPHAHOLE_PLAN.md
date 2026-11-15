# AlphaHole: tabula-rasa AlphaZero for 6-row Black Hole

Goal: train a policy/value net **from random init, by self-play only** — no
opening book, no gap labels, no warm start from the shipped net — and measure
exactly how close it gets to perfect play. The book and the exact solver are
used **only as evaluators**, never as training targets.

Platform: prototype on this Mac (M1 Max, 10 cores, 32 GB), scale to GCP once
the loop demonstrably learns.

## What already exists (reuse, don't rebuild)

The `7d1ffd4` "AlphaZero-lite" work gives us most of the machinery
(`black-hole-go/NEURAL_MCTS.md`):

| Piece | Where | Reuse as-is? |
|---|---|---|
| 23×6×6 obs v0 encoding (Go ↔ Py, golden-tested) | `encode.go`, `az_net.py:encode_obs_v0` | yes |
| `AZNet` (~55k params, policy + tanh margin head) | `az_net.py`, Go forward in `aznet.go` | yes, initially |
| `.bhn` weight format, `-weights` override (no Go rebuild per gen) | `aznet.go`, `save_bhn`/`load_bhn` | yes |
| Net-guided PUCT, Dirichlet root noise, MCTS-Solver proofs | `pkg/blackhole/mcts.go` | yes + small additions |
| Self-play generator (parallel workers, temp sampling) | `cmd/selfplay` | extend |
| 6-fold symmetry augmentation (proven automorphism) | `az_net.py:augment_batch`, `symcheck_test.go` | yes |
| Exact evaluators: book (ply 0–5), gap eval (ply 6–8), golden baseline | `cmd/mcts_eval`, `cmd/eval_solved`, `eval/gapnet_n600.jsonl` | yes |

What does **not** fit and must not be reused blindly:
- `scripts/train_selfplay.py` / `selfplay_loop.sh` warm-start from and **overwrite
  the shipped `pkg/blackhole/weights/aznet.bhn`** and golden files. AlphaHole
  needs its own run directory and must never touch shipped artifacts.
- The previous self-play ran with `K=10–12`, i.e. the exact solver labelled the
  last ~half of every game. That is an oracle; tabula rasa forbids it (see
  "Purity levels").

## Why do this when self-play "failed" before

The earlier failure was *self-play on top of an already-exact net* — it could
only add noise. Tabula rasa asks a different, well-posed question: **starting
from nothing, how far does AlphaZero get, measured against a fully solved
game?** That is a rare benchmark (most AZ results have no ground truth), and it
is a dress rehearsal for the un-oracled variants in `docs/variants-selfplay.md`,
where self-play is the only option. Expectation going in: it should reach
"beats PPO" easily; matching the gap-distilled net is the stretch goal.

## Purity levels

Run the main line pure, keep the others as labelled ablations:

| Level | `K` | Solver in training? | Notes |
|---|---|---|---|
| **P0 pure (main line)** | 1 | No — only the rules (terminal scoring) | True AlphaZero. MCTS-Solver proof propagation from real terminals is allowed (it's just the rules). |
| P1 shallow tablebase | ~6 | Last ~6 plies solved exactly | Cheap; tests whether exact `z` tails help a from-scratch net. |
| P2 deep tablebase | 10–12 | Like the old loop | The "AlphaZero with a tablebase" recipe planned for the variants. |

## Phases

### Phase 0 — Worktree setup and baselines (½ day)

This worktree lacks gitignored data from the main checkout
(`../blackholetraining`). Needed:
- `opening-book/book_v3.jsonl` + `opening-book/results/` (book eval ply 0–5) —
  `bash opening-book/download.sh`, or symlink to the main checkout's copies.
- `opening-book/gap-labels/` (eval only).
- `black-hole-go/bin/` — `make build`.
- Optional, for arena opponents: `black-hole-py/models/` (PPO zips), `export/`.

Then:
1. `make test` (Go), `uv run pytest` (Py) green in the worktree.
2. **Measure throughput** before choosing budgets: Go net forward µs/eval,
   and `cmd/selfplay -k 1 -sims 200 -workers 10` games/s with a random-init net.
   Back-of-envelope: ≤20 moves × 200 sims ≈ 4k evals/game — so on the order of
   10k games/hour locally if the forward is ~0.5 ms. This number drives
   everything below.
3. Evaluate the **random-init net** and the **shipped gap-distilled net** with
   the Phase 1 harness → floor and ceiling reference points.

#### Phase 0 results (2026-10-16)

- Worktree data cloned (APFS `cp -c`) from the main checkout: book, ply-5
  shards, gap labels, `models/`, `black-hole-rust/bin/`. Go tests and pytest
  (77) green.
- **Go forward pass was the bottleneck** (~12 ms/eval, 149 allocs). Rewritten
  (`aznet.go`: weights prepacked channel-last, zero-input skipping, pooled
  scratch) → ~0.5 ms/eval, 0 allocs, golden parity intact. Benchmarks:
  `go test ./pkg/blackhole -bench 'AZNetForward|MCTSNetPure'`.
- Self-play throughput (`K=1`, 200 sims, 10 workers, machine heavily loaded):
  **4.8 games/s random net, 8.7 games/s shipped net** (was ~0.45) ⇒ ~17–30k
  games/hour locally. Re-measure on an idle machine.
- Book eval (`mcts_eval -net -k 1 -c 1.6`, 300 positions, plies 0–5):

  | net | sims | optimal% | flip% | regret |
  |---|---|---|---|---|
  | uniform random moves | – | 41.0 | 33.0 | 0.747 |
  | random-init net (floor) | 200 | 60.0 | 18.0 | 0.497 |
  | random-init net (floor) | 800 | 33.0 | 45.7 | 0.823 |
  | shipped gap-distilled net (ceiling) | 200 | 85.3 | 7.0 | 0.157 |
  | shipped gap-distilled net (ceiling) | 800 | 85.3 | 7.7 | 0.157 |

  The random-init net gets *worse* with more sims (its value head actively
  misleads search) — a useful early signal that the value head is learning.
- `mcts_eval` is single-threaded (~2.6 s/move at 800 sims under load), so the
  Phase 1 fast tier must parallelize or use fewer positions/sims.

### Phase 1 — Evaluation harness first (1–2 days)

Build before training so every generation is scored the same way. One command,
`scripts/az_eval.py --weights gen_NNN.bhn --tier {fast,full}`, emits a JSON report
(and logs to W&B):

**Fast tier (every generation, < ~2 min):**
- Raw-net policy top-1 "is an optimal move" rate vs book, plies 0–5 (sample).
- Raw-net value-head error vs exact book values (MAE in points, sign accuracy).
- Arena vs previous generation (paired openings, both colors) → Elo chain.

**Full tier (every ~10 gens, and for any candidate):**
- `eval_solved` fixed protocol (plies 6,7,8 × 200, sims 400, seed 7, uncapped)
  → directly comparable to `eval/gapnet_n600.jsonl` (96.8% optimal / 1.8% flip)
  with paired McNemar.
- `mcts_eval -net` on book plies 0–5.
- **Points lost vs perfect play**: play full games from the root vs the exact
  solver (book + solver), both colors; report mean margin lost relative to the
  game-theoretic value. This is the headline number.
- Arena vs fixed opponents: random, `ParameterizableBot` ladder, best PPO,
  shipped gap-distilled net (all at equal sims where applicable).

Leakage rule: book/solver data feed only reports, never the replay buffer,
init, or LR schedule decisions beyond coarse go/no-go.

#### Phase 1 results (2026-10-16)

Built:
- `scripts/build_az_evalset.py` → `runs/evalset_v1.jsonl`: 8,579 exactly
  labeled positions, ≤500/ply for **every ply 0–19** (book for 0–5, gap labels
  for 6–19; plies 9 and 19 newly labeled into
  `opening-book/gap-labels/gap_ply9_19_500.jsonl`).
- `black_hole/az_eval.py`: raw-net metrics (Python), parity-checked to the
  digit against Go's raw strategy.
- `cmd/labeled_eval` (parallel net+search vs labels), `cmd/arena` (net / raw /
  random / perfect players, paired colors, exact opening values from the book).
- `scripts/az_eval.py`: fast tier ≈ 20 s, full tier ≈ 5–6 min.

**Found and fixed a search bug:** net-MCTS clipped exact margins to ±1 at
|margin| ≥ 8, so proven +12 and +26 wins tied and search picked arbitrarily
(ply-18 optimal 91% instead of 100%). New opt-in `MCTSConfig.NetValueTanh`
maps margins through `tanh(m/8)` (strictly monotone). AlphaHole uses it and
trains its value head on `tanh(z/8)` targets; the shipped net keeps the clip
(it was trained on clipped targets — switching it needs its own A/B).

Pure-mode (`K=1`, 200 sims) floor and ceiling, full tier:

| | raw optimal / flip | search optimal / flip | vs random | vs perfect (pts/game, result drop) |
|---|---|---|---|---|
| random-init net | 31.8% / 39.9% | 50.4% / 25.6% | 88.5% | −6.28, 48% |
| shipped net | 61.1% / 17.5% | 69.0% / 12.9% | 94.5% | −2.40, 40% |

The shipped net is weak late (it never trained past ply 8; in the app the
solver plays plies ≥ 9), so it is a soft ceiling in pure mode — AlphaHole can
plausibly beat it here. Exact ground truth (`perfect`) is the real target.

### Phase 2 — Self-play loop (2–3 days)

**Go (`cmd/selfplay` + `mcts.go`), small extensions:**
- Confirm `K=1` works as "rules only" (the leaf at one empty is terminal); add a test.
- Record per-position root mean value `q` alongside visits, so training can use
  the `z`/`q` blend.
- **Playout-cap randomization** (KataGo): with prob ~0.25 do a full search
  (e.g. 400 sims) and record a policy target; otherwise a fast search (~80 sims),
  play the move, record value only. ~2–3× more games per CPU hour.
- Temperature: sample ∝ visits for the first ~6 plies, argmax after (the old
  default `tempmoves=20` samples the *whole* game, which inflates `z` noise —
  the documented cause of the last failure).
- Optional resignation is pointless (games are 20 plies) — skip.

**Python orchestrator `scripts/alphahole.py`** (resumable, one process):
```
runs/alphahole/<run>/
  config.json            # all hyperparams, git sha, purity level
  gen_000.bhn            # random init
  selfplay/gen_NNN.jsonl # positions from net NNN
  gen_NNN.bhn, gen_NNN.pt (optimizer state)
  eval/gen_NNN.json
```
Loop: generate N games with `gen_k` → append to replay buffer (sliding window,
e.g. last 250k–500k positions) → train M steps sampling uniformly from the
window with 6-fold augmentation → write `gen_{k+1}` → fast eval → (periodic full
eval). No gating (AZ-2018 style); the Elo chain catches regressions and every
gen is kept for rollback.

**Training details:**
- Loss: policy CE to π (visits^1) + value MSE to target + L2 (1e-4).
- Value target: margin/`VALUE_SCALE` (keeps the Go forward pass and MCTS value
  space unchanged). Start with `z`; try `(z+q)/2` if value noise stalls learning.
- Start from the existing 55k-param `AZNet` so results compare directly with the
  distilled net and ship in WASM unchanged.

#### Phase 2 status (2026-10-16)

Built as planned: `cmd/selfplay` gained `-tanh/-vscale`, playout-cap
randomization (`-pfull/-fastsims`; noise only on full searches) and per-record
`ply`, `q` (root search value) and `full`; past `-tempmoves` it now plays
search's own pick (visit leader with proven-move override) instead of raw
argmax-visits. `scripts/alphahole.py` runs the loop (resumable, config-guarded,
`metrics.jsonl` + optional W&B). Defaults: 2000 games/gen, 200 full / 50 fast
sims, pfull 0.25, alpha 0.8, tempmoves 6, window 400k positions, reuse 4,
AdamW lr 2e-3, batch 512, MPS.

Smoke run (200 games/gen): ~12 s self-play, 2–5 s training, ~20 s fast eval
per gen. Gen 1 raw policy optimal 31.8% → 43.6%; each gen beat its
predecessor (68%, 64%).

### Phase 3 — First local runs (1 week of wall-clock, mostly unattended)

- Smoke run: ~20 gens × 2k games, confirm Elo rises and policy-optimal% climbs
  off the random floor.
- Main P0 run: tune `sims`, games/gen, window, LR on the fast tier only.
- Milestones: ① beats random 99%+; ② beats best PPO; ③ raw-policy optimal rate
  at plies 0–5 approaches the book-only net's; ④ full-tier gap eval approaches
  the gapnet baseline.
- If learning plateaus early: suspect value noise first (temperature, `z`/`q`
  blend), then net capacity (Phase 4).

#### Phase 3 results: run `p0` (2026-10-16)

Defaults above, 30 gens × 2000 games, ~65 s/gen (≈35 min total, machine
moderately loaded). Full tier, pure mode (`K=1`):

| gen | raw opt / flip | search 200 opt / flip | search 800 opt | vs shipped (W-D-L) | vs perfect (pts/game, result drop) |
|---|---|---|---|---|---|
| 0 (random) | 31.8 / 39.9 | 50.4 / 25.6 | 50.0 | 17-14-69 | −6.28, 48% |
| 10 | 60.1 / 15.7 | 67.3 / 13.1 | 68.8 | 71-12-17 | −1.92, 44% |
| 20 | 61.7 / 15.4 | 70.7 / 12.0 | 72.7 | 41-29-30 | −1.24, 34% |
| 30 | 64.9 / 14.1 | 73.0 / 11.0 | 74.8 | 41-31-28 | −1.06, 32% |
| shipped | 61.1 / 17.5 | 69.0 / 12.9 | 69.9 | — | −2.40, 40% |

Milestones ①② passed by gen 10 (beats random 100%, beats the shipped net in
pure mode). Still improving at gen 30 (search optimal +~0.3 pt/gen, points
lost vs perfect still falling). Raw policy improves slowly and late-ply value
error stays high (0.35–0.39 at plies 16–19) — consistent with a capacity
limit of the 55k net. The vs-shipped score is noisy at 100 games (77% → 56%
while every exact metric improved); trust the exact metrics.

`p0` continued to gen 100 (faster kernel from gen 37; ~45 s/gen while sharing
the CPU with `r1`):

| gen | raw opt / flip | search 200 opt / flip | search 800 opt | vs shipped (W-D-L) | vs perfect (pts/game, result drop) |
|---|---|---|---|---|---|
| 50 | 68.6 / 12.8 | 77.0 / 9.5 | 79.4 | 49-24-27 | −0.82, 28% |
| 70 | 73.4 / 10.5 | 81.0 / 8.0 | 83.6 | 53-29-18 | −0.76, 26% |
| 100 | 74.8 / 9.7 | 82.4 / 7.3 | 85.3 | 57-34-9 | −0.90, 24% |

Plateauing from ~gen 70 (search +1.4 pt over the last 30 gens; vs-perfect
flat within its 50-game noise). Raw opening policy at plies 3–5 (85/81/75%)
is close to the book-distilled shipped net. The weak spot is the late game:
value MAE 0.29–0.40 at plies 15–19 and raw ply-19 policy only 56% (search
fixes it: 100%). Late-game scoring is exact neighbor arithmetic — the
capacity test below targets this.

### Phase 4 — Ablations (as compute allows)

- Purity: P0 vs P1 vs P2 at equal CPU-hours.
- **Done — run `r1`, res6x64 (459k params, 8.6× p0), 60 gens, same settings:**

  | gen | net | raw opt / flip | value MAE | search 200 opt / flip | search 800 | vs perfect |
  |---|---|---|---|---|---|---|
  | 30 | p0 / r1 | 64.9 / 14.1 vs 65.1 / 14.3 | 0.197 / 0.208 | 73.0 / 11.0 vs 72.5 / 11.2 | 74.8 / 74.6 | −1.06 / −1.56 |
  | 60 | p0 / r1 | 71.7 / 11.4 vs 73.7 / 10.3 | 0.191 / 0.200 | 79.3 / 8.6 vs 80.8 / 8.0 | 81.7 / 83.1 | −0.74 / −0.64 |

  Per generation r1 pulls ahead from ~gen 40 (+2 pt raw, +1.5 pt search);
  per unit of compute it is behind (~5× cost/gen; p0 gen 100 search 82.4%
  > r1 gen 60 80.8%). **The late-game value error is unchanged ply for ply**
  (0.30/0.30 at ply 15, 0.43/0.45 at ply 18): trunk capacity is not that
  bottleneck. Prime suspect: the value head both nets share squeezes the
  trunk through a *single-channel* 1×1 conv before the FC layers — a narrow
  funnel for exact neighbor-sum arithmetic. Next: widen it (e.g. 1×1 → 8–16
  channels, or add global pooling) on the cheap plain trunk.
- **Done — run `v1`, `plain-v8` (8-channel value conv, 66k params, same
  per-eval cost), 100 gens, otherwise identical to p0 (`5cc9809`):**

  | gen | p0 → v1 raw opt | search 200 | search 800 | late MAE (15–19) | vs shipped |
  |---|---|---|---|---|---|
  | 20 | 61.7 → 63.9 | 70.0 → 73.2 | — | 0.379 → 0.350 | — |
  | 40 | 65.6 → 70.6 | 74.4 → 78.0 | 76.5 → 80.7 | 0.380 → 0.358 | 58 → 68.5% |
  | 60 | 71.7 → 73.7 | 79.3 → 81.2 | 81.7 → 84.5 | 0.363 → 0.313 | 66 → 72% |
  | 100 | 74.8 → 75.0 | 82.4 → 82.4 | 85.3 → 85.0 | 0.326 → 0.307 | 74 → 77% |

  The wide head **learns ~20 generations faster but plateaus at the same
  place**. Gen-100 head-to-head (146 games, all ply-2 openings, 200 sims
  K=1): v1 vs p0 58-36-52 (52%, +0.12 pts) — a tie. Vs perfect (146 games):
  p0 −0.79, v1 −0.71 pts/game, result drop 24.0% / 24.7% — a tie.

  The eval set's late plies come from the *shipped* net's games, so its value
  MAE mixes in distribution shift. On 2,500 exactly labeled positions sampled
  from each net's own play (`gap_label -weights`, plies 15–19), MAE is about
  half: p0 0.13–0.20, v1 0.12–0.17 (v1 lower by ~0.01–0.03 on both sets). That
  residual matches the training value MSE (~0.02, RMS ~0.14) — the nets fit
  their targets about as well as those targets allow. Next suspect is **target
  noise**: z is the outcome of noisy 200-sim play, not the exact value, and
  the endgame is cheap to solve. Next: label positions with ≤ N empties by
  the exact solver in self-play (rules-only, so still tabula rasa) and/or the
  q-blend (`--q-weight`).
- **Endgame diagnosis (v1 gen 100, plies 18–19).** In-distribution the value
  is fine (median error ~0.4 pts on its own self-play; game z equals the exact
  value 100% of the time), but on endgames from other players' games it is
  not (median ~3.5 pts, right winner ~75% on the eval set): it learned its own
  narrow endgame distribution, not the arithmetic. Separately, the **ply-19
  policy target was a bug**: net MCTS stops once the root is proven, and at
  the last ply both children are terminal, so visits were always 1/1 and the
  net was trained toward 50/50 (raw ply-19 optimal ~55%). Plies 14–18 targets
  were fine (argmax optimal 89–99%). Fixed in `45accd8`: proven roots report
  Visits = 1 on proven-optimal moves.
- **Done — run `x1`: v1 + ply-19 fix + `--exact-empties 6 --prandom 0.5`**
  (z = exact rules-only value at ≤ 6 empties, ~35% of positions; one random
  move in half the games, positions before it dropped → ~28k vs 40k
  positions/gen):

  | gen 100 | v1 | x1 |
  |---|---|---|
  | late value MAE (eval set, 15–19) | 0.307 | 0.216 |
  | ply 18 / 19 error, eval set, median pts | 3.4 / 3.7 | 2.4 / 2.0 |
  | ply 19 right winner, eval set | 76% | 93% |
  | raw ply-19 optimal | 53% | 92% |
  | raw optimal excl. ply 19 | 76.4 | 74.5 |
  | search 200 / 800 | 82.4 / 85.0 | 81.6 / 84.5 |
  | vs perfect (146 games), pts/game | −0.71 | −0.60 |

  Head-to-head x1 vs v1 (146 games): 41-44-61 (43%, −0.58 pts) — slightly
  worse, ~1.7 SE. x1 trailed v1 by 3–4 search-opt points through gen 80;
  per position trained, x1 at gen 100 ≈ v1 at gen 70, where they are level.
  **Endgame values got much better but strength did not**: K=1 search
  already resolves the last plies exactly, so the remaining loss is in the
  middle game (plies 6–14). Next: keep the ply-19 fix and exact labels (free);
  keep pre-random-move positions for the policy loss (mask only their value)
  to remove the data penalty; ablate exact-only vs prandom; diagnose plies
  6–14 against exact labels the same way.
- **Done — `x2`**: x1 + `--prerand policy` (`ef3d931`): positions before
  the random move are kept for the policy loss with the value loss masked.

  | gen 100 | v1 | x1 | x2 |
  |---|---|---|---|
  | search 200 / 800 opt | 82.4 / 85.0 | 81.6 / 84.5 | 83.2 / 86.2 |
  | raw opt excl. ply 19 | 76.4 | 74.5 | 75.7 |
  | late value MAE (15–19) | 0.307 | 0.216 | 0.200 |
  | vs perfect (146 games), pts/game | −0.71 | −0.60 | −0.64 |
  | head-to-head vs v1 (146) | — | 43% (−0.58) | 43.8% (−0.41) |

  Recovering the data closes most of x1's per-generation lag (search 83.2%
  is the best of any run), but strength vs perfect play is still a tie and
  both x-runs lose ~43% head-to-head to v1. Arena games from the 146 ply-2
  openings are deterministic and follow main lines, which v1 trained on
  exclusively, so this may be home-field; vs perfect is the neutral measure.
- **Middle-game diagnosis (v1 gen 100, plies 2–14).** Search barely helps at
  plies 3–9 (ply 7: raw 65.8%, 200 sims 67.2%, 800 sims 68.8%; ply 13: 72 →
  78 → 85%). Why, on the eval set and on 2,700 exactly labeled positions from
  v1's own play (same picture on both):
  - The best move beats the second-best by **exactly 1 point** in 88–100% of
    positions at plies 2–9 (70–97% on own play at 6–14).
  - The net's value of the resulting positions is off by a median 0.5–0.8
    points (p90 1–2.5), so ranking moves by value ("value-only" pick) is no
    better than the raw policy (61–74%). Search can't resolve 1-point gaps
    with ~1-point leaf noise, which is why 4× more sims doesn't help.
  - **The targets are that noisy.** Same-seed self-play (300 games) labeled
    once with game z and once exactly (`-exactempties 13`): z equals the
    exact value in only 47% of positions at plies 8–9 (56–68% at 10–12),
    with sd ≈ 1.0–1.15 points and the wrong result class 11–20% of the time;
    bias ≈ 0. The noise is the net's own later mistakes, so it learns "value
    under my play", ~1 point blurry, exactly the resolution needed.
  - The root search value q is a better target in the middle game: RMSE vs
    exact (value space) at ply 8 is z 0.124 vs q 0.064, ply 10 0.111 vs
    0.073; a 50/50 blend is best at plies 11–14; z / exact wins from ply 15.
    Exact labels cost nothing to ~10 empties but 10× self-play time at 13.
  Candidate follow-up (not yet run): x2 + `--q-weight 0.5` (exact labels at
  ≤ 6 empties keep their exact value); further, depth-dependent blending or
  exact labels to ~10 empties.
- **Done — `x3`**: x2 + `--vscale 2` (value target tanh(margin/2)). The game
  often swings from won to lost on one move, and with vscale 8 the target is
  near-linear in margin around 0, so +1 vs −1 mattered no more than +5 vs +3.
  vscale 2 makes the value nearly a win/draw/loss signal.

  | gen 100 | v1 | x2 | x3 |
  |---|---|---|---|
  | search 200 opt / flip / regret | 82.4 / 7.4 / 0.23 | 83.2 / 6.9 / 0.22 | 83.1 / **5.5** / 0.30 |
  | search 800 opt / flip | 85.0 / 6.6 | 86.2 / 6.2 | 85.6 / **4.8** |
  | vs perfect, 800 games (ply-3 openings): pts/game | −0.68 | −0.61 | **−0.53** |
  | vs perfect: result dropped | 27.8% | 27.2% | **21.1%** |
  | vs perfect: W-D-L | 145-268-387 | 146-274-380 | 188-254-358 |
  | x3 head-to-head (800 games) | 64.2%, +0.41 | 64.5%, +0.45 | — |

  (x2 vs v1 on the same 800 games: 47.4%, −0.08 — the earlier "x-runs lose
  to v1" was mostly small-sample/home-field.) x3 is the strongest net by a
  clear margin (+~100 Elo over both). Per ply, its search flips fewer results
  at every ply ≥ 7 and even gives up fewer points through ply 11; its higher
  total eval-set regret comes entirely from plies 14–18 (0.25–0.68 vs
  0.0–0.15), where the result is already settled and tanh(m/2) no longer
  distinguishes +6 from +12. Possible fixes: a small linear term in the value
  target, or a WDL head plus a margin head (search on WDL, tiebreak on
  margin). Shipped in the app (see Phase 6 status).
- **RuleBot baseline** (`strat:s=rule` arena player, `cmd/strat_curve`;
  also in every full eval). 800 games from ply-3 openings:

  | | vs perfect: pts/game, result drop | vs RuleBot (net's view) |
  |---|---|---|
  | RuleBot | −0.81, 27.4% | — |
  | v1 | −0.68, 27.8% | 42.6%, −0.26 |
  | x2 | −0.61, 27.2% | 42.9%, −0.14 |
  | x3 | −0.53, 21.1% | 55.3%, +0.28 |

  Not transitive: RuleBot loses more to perfect play than v1/x2 yet beats
  both. It likely exploits their thrown results (it plays the exact endgame
  from 11 empties); x3, which drops far fewer results, is the only net
  ahead of it.
- **Done — `w1`**: x2 + WDL head (`plain-v8-wdl`, `--wdl 0.2`, vscale 8):
  search value (1−w)(P(win)−P(loss)) + w·tanh(m/8), exact (1−w)·sign(m) +
  w·tanh(m/8). WDL head picks the right result on 82% of eval positions.

  | gen 100 | x3 | w1 |
  |---|---|---|
  | search 200 / 800: opt | 83.1 / 85.6 | 81.3 / 83.2 |
  | search 200 / 800: flip | 5.5 / 4.8 | 5.1 / 4.3 |
  | vs perfect, 800 games: result drop / pts | 21.1% / −0.53 | **17.4%** / −1.51 |
  | vs RuleBot, 800: score / pts | 55.3% / +0.28 | **59.5%** / −0.19 |
  | w1 vs x3, 800 | — | 52.9% score, −0.38 pts |
  | K=12, 2000 sims, 2.5 s (not the site's setting), 100 games | | w1 vs x3 52% (−0.13); vs perfect −0.22, drop 3% (x3 −0.10, 5%); vs RuleBot 65.5%, +1.17 |

  w1 keeps results best but throws away points once the result is settled.
  **The late-game slack (x3 and w1) is a search artifact, not the value
  map:** at K=1 PUCT never visits low-prior moves, so 2–4-empty positions go
  unproven and the visit argmax is played. Plies 16–18, 200 sims: regret
  K=1 x3 0.561 / w1 0.398 vs K=4 x3 0.012 / w1 0.002. It vanishes at K=12,
  where w1 and x3 are a tie, but the site plays at K=1 (see "Site
  settings"), so this artifact is live there. Self-play has the
  same artifact (late policy targets from unproven searches). Next: try
  giving the net a representation that can actually express endgame arithmetic
  at K=1 (`EncodeObsV2`: safe-piece collapsing + banked score + scalar open-piece
  magnitude) and fixing `selectPUCT` (proven-child pruning + dynamic FPU) before
  falling back to K=6 (the P1 shallow-solver purity level).
- **Done — horizon value targets (`h13` → `hw`, 2026-11-14).** Measured
  first: in o2 gen 45's own self-play (300 games, K=1), the final margin
  differs from the exact value at 12 empties in **45% of games** and the
  result changes in **27%**, so every early-game z carries the net's later
  mistakes. Exact labels are now cheap deep into the game (per 100 games:
  E=12 ~2 s, 13 ~2.6 s, 14 ~4.8 s, 15 ~16 s vs ~2 s at E=6). New
  `selfplay -horizonz` / `alphahole.py --horizon-z`: positions above
  `--exact-empties E` get z = the exact value of the game's first position at
  ≤ E empties. A/B, both warm-started from o2 gen 45, 20 gens, lr 5e-4
  (`make alphahole-c2` control: E=6, game z; `make alphahole-hw`: E=13 +
  horizon z):

  | | c2 (control) | hw |
  |---|---|---|
  | training value MSE | 0.097 | **0.057** |
  | eval-set value MAE, plies 10–18 | | −5–10% |
  | search 200 / 800 opt (gen 10, full tier) | 82.4 / 85.1 | 81.9 / 84.9 |
  | vs perfect (gen 10, 100 games) | −0.68 | −0.76 |
  | head-to-head hw vs c2 (400 games, K=1, 200 sims) | gen 10: 50.9%, gen 20: 50.0% | |
  | hw gen 20 vs o2 gen 45 (400) | | 53.8%, +26 Elo (~1.5 SE) |

  **Cleaner targets, same strength.** The net already fits its own
  distribution; what limits K=1 search is the value of positions *off* its
  line of play (eval-set MAE ~0.4 at plies 11–16 vs training MSE 0.06). The
  plain net is plateaued under both recipes; c2's metrics were flat for 20
  gens. Not shipped. `--horizon-z` also moves solver labels from the last 6
  to the last 13 empties, a purity step (P1-ish) for no gain, so it stays off.
- **Capacity probe on fixed data (2026-11-14).** Same 380k-position window,
  6,000 steps from scratch, eval-set metrics (all under-trained in absolute
  terms; the ordering is the point):

  | arch | params | targets | held-out value MSE | eval MAE mid (6–14) / late (15–18) | raw opt mid |
  |---|---|---|---|---|---|
  | plain-v8-o2 | 68k | hw (clean) | 0.086 | 0.416 / 0.745 | 58.7 |
  | res4x48-v8-o2 | 193k | hw | 0.078 | 0.379 / 0.672 | 63.0 |
  | res6x64-v8-o2 | 478k | hw | 0.067 | 0.352 / 0.600 | 65.5 |
  | plain-v8-o2 | 68k | c2 (game z) | 0.128 | 0.427 / 0.749 | 58.5 |
  | res6x64-v8-o2 | 478k | c2 | 0.114 | 0.366 / 0.639 | 65.7 |

  Capacity cuts off-distribution value error ~4× more than cleaner targets
  do. (`r1`'s "bigger isn't worth it" was per CPU-hour with the old encoding
  and noisy targets.) Go forward, native, loaded machine: plain 168 µs,
  res4x48 645 µs, res3x64 953 µs, res6x64 1,744 µs per eval. At the site's
  2000 sims / 5 s browser budget res4x48 roughly fits; res6x64 would be
  time-capped near ~700 sims, so v2 candidates must win at **equal time**.
- **Done — v2 `r4`: res4x48-v8-o2 (193k params, 2.8× o2), 2026-11-14.**
  Same recipe and purity as o2 (exact labels only at ≤ 6 empties, game z).
  Bootstrapped by `scripts/distill_az.py` on the o2 + c2 self-play data
  (1.68M positions, 30k steps; `make alphahole-distill-r4`), then 30 gens of
  self-play (`make alphahole-r4`, ~2.7 min/gen). The same distillation into the
  plain net gives raw opt 68.4% / value MAE 0.416; into res4x48 it gives
  73.0% / 0.285, already level with o2 gen 45 (72.3% / 0.290) before any
  self-play. All K=1, ply-3 openings, seed 11, vs shipped o2 gen 45:

  | | distilled (gen 0) | r4 gen 15 | **r4 gen 30** |
  |---|---|---|---|
  | head-to-head, 200 sims | 57.0% (400) | 58.5%, +60 Elo (400) | **61.2%, +79 Elo, +0.56 pts (800)** |
  | equal time: 2000 sims, 1.2 s/move cap | 55.0% (200) | | **57.4%, +52 Elo, +0.20 pts (400)** |

  | vs perfect play, 200 sims, 800 games | o2 gen 45 | r4 gen 30 |
  |---|---|---|
  | points lost / game | 0.59 | **0.48** |
  | result dropped | 17.5% | **14.0%** |

  Eval-set metrics barely move (search 200 opt 82.7 vs 82.3, value MAE 0.282
  vs 0.293): its positions come from other nets' games, and the win shows up
  in play. Cost: Go forward ~3.8× plain (WASM under Node, loaded machine:
  1.74 ms vs 0.54 ms/eval), so 2000 sims ≈ 3.5 s on an M1 Max, inside the 5 s
  cap; slower devices will be time-capped (hence the equal-time row).
  Candidate to replace o2 as AlphaHole; not shipped yet.
- Net capacity (original note): residual tower (e.g. 6×64) — more interesting tabula rasa than
  for distillation, since the earlier "bigger didn't help" finding was in the
  data-rich supervised setting. Larger nets may need batched inference (Phase 5)
  and a new Go forward for shipping.
- Observation: "safe-piece" planes (FABLE_PLAN Phase 2) — locked-in pieces
  collapse to banked score, removing irrelevant state. Needs Go encode twin.
- Value head: auxiliary WDL head alongside margin.

### Phase 5 — Cloud scale-out (once Phase 3 shows a learning curve)

- Simplest win first: the Go CPU actors scale linearly — one high-core GCP VM
  (e.g. 64–96 vCPU) running `cmd/selfplay` workers, learner on the same box or a
  small GPU VM, run dir synced via GCS. No code change beyond paths.
- Only if the net grows (Phase 4): batched GPU inference actors (Python game
  engine via numba or a Go↔Py batching server). Defer until it's needed.

### Phase 6 — Ship (optional)

If an AlphaHole net beats or matches the gap-distilled net on the paired
protocol, or is just interestingly different, add it as a separate app opponent
("AlphaHole") — an extra embedded `.bhn` in `solver6.wasm`, never replacing
`aznet.bhn` without its own A/B. Write up results in `docs/` alongside the MCTS
journey posts (the "how close does tabula rasa get to a solved game" curve is
the story).

### Site settings (the only ones that count)

**On the site AlphaHole (shown as "AlphaVoid") plays pure K=1: net-guided MCTS,
no exact solver at any ply.** `black-hole-ts/src/App.tsx`: `sims: 2000, k: 1,
maxMillis: 5000, model: 'alphahole'`. MCTS-Solver proofs from real terminals
(the last empty cell) are just the rules and still apply. Judge candidates at
K=1. Measurements at K=12 mostly measure the exact solver from 12 empties, not
the net, and say nothing about the site.

### Phase 6 status

Shipping history (`weights/alphahole.bhn` in `solver6.wasm`,
`blackHoleMcts({model: "alphahole"})`):

| date | net | how it was picked |
|---|---|---|
| 2026-10-16 (`5d7fd61`) | `p0` gen 100 | first AlphaHole opponent |
| 2026-10-17 | `x3` gen 100 (`plain-v8`, vscale 2; `AlphaHoleValueScale = 2`) | |
| 2026-10-21 (`392dbc5`) | `o2` gen 45 (`plain-v8-o2`, EncodeObsV2) | K=1 eval below; the site switched to K=1 in the same commit |

**AlphaVoid II (2026-11-14):** `r4` gen 30 is embedded separately as
`weights/alphahole2.bhn` (wasm model `"alphahole2"`, opponent "AlphaVoid II",
on the site by default). It is an additional opponent; `alphahole.bhn` (AlphaVoid, o2 gen 45) is
unchanged. WASM under Node, idle M1 Max: 2000 sims ≈ 1.6 s/move (AlphaVoid
0.6 s).

K=1 measurements of the shipped `o2` gen 45 (200 sims): vs perfect play
**14% result drop**, endgame regret 0.227 pts/move at plies 16–18; vs the
book-distilled `aznet.bhn` 62-33-5 W-D-L (78.5%). Nothing has been measured at
the site's exact budget (2000 sims, 5 s browser).

The earlier A/Bs that picked `p0`, `x3` and `o2` against Singularity and
perfect play were run at K=12 (2000 sims, `ms=2500`), where both nets only
decide plies 2–8 and the solver plays the rest. They are superseded and left
out here (see git history before this section was rewritten).

What the net optimizes: value targets are `tanh(z/2)` of the final margin, and
exact results go through the same map. It strictly prefers a win to a draw
(+1 → 0.46, 0 → 0, −1 → −0.46) and cares little about margin once the result
is settled (+6 → 0.995, +12 → 0.9999).

## Risks / open questions

- **Throughput** is unmeasured — Phase 0 may change budgets by an order of magnitude.
- **55k params may cap tabula rasa below the distilled net** (the distilled net had
  perfect labels; self-play targets are noisier). Phase 4 tests this.
- **Rules drift**: training uses the Go engine only (source of truth), so the
  Python numba engine isn't on the critical path — good. Keep it that way.
- **Draws/margins**: a margin target rewards running up the score; if win rate
  suffers, consider a win/loss-weighted value or the WDL head.

## Unproven ideas to try

### Playing strength & sample efficiency

- **Done — `o2` (`EncodeObsV2`: safe-piece collapsing + banked score + scalar open-piece magnitude)**:
  Implemented 28-channel observation in Go (`pkg/blackhole/encode.go:EncodeObsV2`) and PyTorch
  (`az_net.py:encode_obs_v2`), golden-parity tested in `aznet_test.go:TestAZNetV2Golden`.
  Planes 0..9 / 10..19 hold mover/opponent *open* pieces, 24..25 hold binary safe pieces (0 empty neighbors),
  26 holds signed open value / 10.0, and 27 holds mover banked score / 55.0.

  *Findings at K=1 (sims 200)*:
  - **Endgame (plies 16–18)**: cuts regret by more than half vs shipped champion `x3` ($0.360 \to 0.147$ at gen 10,
    $0.200$ at gen 25, $0.227$ at gen 35 and gen 45; 93.0% optimal, **0.0% flips**).
  - **Midgame (plies 6–14)**: strictly outperforms V0 under identical data (+3.3% optimal at 15 ep, reaching
    73.3% optimal at gen 10, 77.3% optimal at gen 25, 82.0% optimal at gen 35, and **83.3% optimal / 4.7% flips / 0.187 regret at gen 45**).
    - Ply 6: 96.7% optimal, 3.3% flips, 0.033 regret (was 80.0% opt / 13.3% flips at gen 25).
    - Ply 8: 90.0% optimal, 3.3% flips, 0.100 regret (was 80.0% opt / 10.0% flips at gen 25).
    - Ply 10: 76.7% optimal, 6.7% flips, 0.233 regret.
    - Ply 12: 73.3% optimal, 6.7% flips, 0.300 regret.
    - Ply 14: 80.0% optimal, 3.3% flips, 0.267 regret.
  - **Annealing stages**:
    - *Gens 26–35 (`lr 5e-4`)*: value MSE dropped from 0.1090 down to 0.1023; midgame optimal rate jumped from 77.3% to 82.0% (+4.7%), flip rate dropped to 5.3%, regret to 0.200.
    - *Gens 36–45 (`lr 1e-4`)*: value MSE dropped to 0.1005 (gen 36) / ~0.102; midgame optimal rate reached 83.3%, flip rate dropped to 4.7%, regret dropped to 0.187.
  - **Arena (gen 45 vs shipped `aznet.bhn`, 100 games at K=1)**: 62-33-5 (**78.5% score, +225 Elo**, +2.36 margin).
  - **Arena (gen 45 vs gen 35, 100 games at K=1)**: 42-20-38 (52.0% score, +14 Elo, +1.31 margin).
  - **Vs perfect play**: result drop down to 14% (from 21.1% in `x3`).
- **Done — Dynamic First-Play Urgency (FPU) & proven-child pruning in `selectPUCT` (`mcts.go`)**:
  1. *Proven-child pruning*: skipped already-proven children in `selectPUCT` (`if kid != nil && kid.proven { continue }`),
     falling back to best proven move if all proven, and bounding backup by `bestProvenVal`.
  2. *Parent-relative FPU*: replaced fixed $Q=0$ optimism with `fpuQ = max(-1.0, parentQ - 0.2)` so losing nodes
     do not waste simulations cycling through low-prior unvisited blunders.
  *Measured impact on Gen 10 at K=1 (sims 200)*:
  - Overall midgame optimal% rose from 73.3% to **75.3%**, flip rate dropped to **6.7%**, regret dropped to **0.307**.
  - Search speed improved by **23%** ($25.0 \to 19.2$ ms/move) due to pruned branches.
  - Ply 12 optimal% rose from 70.0% to **76.7%** (0.0% flips); Ply 14 optimal% rose from 76.7% to **83.3%** (0.0% flips, 0.167 regret).
  - Endgame flip rate across plies 16–18 held strictly at **0.0%** (Ply 17: 95.0% optimal, 0.0% flips).
- **Tested — Ply-scheduled $z / q$ value target blending**: tested weighting MCTS root $q$
  in early/midgame plies (0.6 and 0.2, tapering to 0 at ply 14). While training value MSE
  dropped substantially (from ~0.100 down to 0.040, reflecting $q$'s lower variance),
  head-to-head arena and exact solver evaluation showed no gain (47.5%–49.0% score vs control).
  Pure terminal game outcome $z$ acts as an unbiased Monte Carlo anchor; blending $q$
  introduces self-referential bootstrapping bias that preserves search misconceptions. Pure $z$
  remains the superior value target for AlphaZero training.
- **Done — Neural evaluation transposition cache in `mcts.go`**:
  Implemented direct-mapped 2048-entry Zobrist hash table cache (`netEvalCache`) for `netEval`
  in `mcts.go`, pooled with `sync.Pool`.
  *Measured impact*:
  - Completely eliminates redundant forward passes across transpositions where move order commutes.
  - Overall midgame search latency reduced from **18.5 ms $\to$ 16.6 ms/move**, with late midgame (ply 14) dropping from **14.0 ms $\to$ 11.0 ms/move** (21% faster).
  - Baked directly into `solver6.wasm`.
- **Tested — Two-scale tanh value target (without a separate WDL head)**:
  Tested $V(m) = 0.8\tanh(m/2) + 0.2\tanh(m/12)$ in `mcts.go` (`NetValueTwoScale`) and training.
  *Findings*:
  - **Endgame precision ($K=1$, plies 16–18)**: Reached **100.0% optimal play and 0.000 regret** across all 300 test positions (vs 74.3% opt / 1.19 regret for single-scale), proving it completely fixes margin insensitivity in settled positions.
  - **Midgame & Win Rate**: Midgame optimal rate was essentially identical (80.7% vs 81.3%), and head-to-head match at $K=1$ was a dead tie (40–18–42, 49.0% score, −0.04 margin).
  - **Vs Perfect Play ($K=12$)**: Result drop rate was 2.0% (1/50) vs 0.0% (0/50) for single-scale.
  - *Conclusion*: single-scale $\tanh(m/2)$ was kept on a wrong premise (that the site plays at $K=12$, which solves endgames exactly). The site plays at $K=1$ (see "Site settings"), where the endgame margin slack that two-scale fixes is live, and 1/50 vs 0/50 is too small to separate them. Open: re-test both at K=1.
- **Fallback (P1 shallow solver): align self-play and eval search frontier
  (`K=6`) with the closed-form leaf solver**: only after testing `EncodeObsV2` +
  `selectPUCT` fixes at pure `K=1` (since raising `K` stops training the net on
  plies 15–19 and steps from P0 to P1). `minmax.go` solves $\le 6$ empties
  (`b.filled >= 15`) via unrolled closed-form functions (`sextVal`..`pairVal`)
  with no tree or TT (~µs vs ~0.5 ms for a net eval). Running with `K=6`
  (matching `--exact-empties 6`) eliminates late-game search slack and lets
  `mctsProveNet` propagate exact proofs up into plies 11–14, at the cost of
  conceding the last 5 plies to the rules-only leaf solver.

### Runtime & training throughput

- **Canonical-hash neural eval cache / DAG MCTS (`mcts.go`)**: move order
  frequently commutes in the opening when pieces don't lock each other, reaching
  identical canonical Zobrist hashes (`work.CanonicalHash()`). Cache
  `AZNet.Forward` outputs per search (or per game) keyed by canonical hash,
  orienting the 21 policy logits via `symMaps`, and optionally reuse the chosen
  child's subtree on the next move.
- **Direct sparse lookup for `conv1` & triangle-aware convs (`aznet.go`)**:
  `EncodeObs` writes a plane-major buffer that `ForwardWDL` immediately
  transposes to channel-last before scanning for nonzeros in `apply8`. Because
  each of the 21 valid cells activates at most 3 input planes (piece/empty,
  valid, turn/seat) and 15 of the 36 grid positions are off-board padding,
  `conv1` can accumulate directly from a precomputed table indexed by `(cell,
  piece_val)` into the first hidden layer — skipping `EncodeObs`, the transpose,
  and off-board `conv1` taps.
- **In-memory replay ring buffer & on-device encoding (`alphahole.py`)**:
  `load_window()` currently decompresses 10–15 `.npz` archives from disk every
  generation, and `train_gen` runs `augment_batch` + `encode_obs` in CPU NumPy
  every step before copying `(B, 24, 6, 6)` `float32` tensors (3,456 B/sample)
  to `mps`/`cuda`. Keep the sliding window resident in memory across generations
  (using uncompressed `np.savez` on disk) and transfer compact `(B, 21)` `int8`
  cells to the device, performing symmetry permutation and plane expansion on
  GPU/MPS.
