# Neural MCTS + self-play

A policy/value net guides Monte-Carlo tree search in the opening, while the exact
minimax solver still plays the endgame. The net is trained first by supervised
learning on the opening book, then improved by AlphaZero-style self-play. No ONNX
runtime ships to the browser — the net runs as a hand-written forward pass inside
the solver WASM.

## The pieces

| Concern | Where |
|---|---|
| Observation encoding (23×6×6, v0) | `pkg/blackhole/encode.go` ↔ `black_hole/az_net.py:encode_obs_v0` |
| Net forward pass (Go, for search) | `pkg/blackhole/aznet.go` |
| Net definition + weight I/O (Python) | `black_hole/az_net.py` (`AZNet`, `save_bhn`, `load_bhn`) |
| Net-guided PUCT search | `pkg/blackhole/mcts.go` (net path) |
| Weights (single source of truth) | `pkg/blackhole/weights/aznet.bhn` (embedded via `go:embed`) |
| Supervised training (book) | `black-hole-py/scripts/train_az_net.py` |
| Self-play data generation | `cmd/selfplay` |
| Self-play training | `black-hole-py/scripts/train_selfplay.py` |
| Gap eval (ply 6–8, solver truth) | `cmd/eval_solved` |
| Book eval (ply 0–5) | `cmd/mcts_eval` |
| One iteration, end to end | `black-hole-py/scripts/selfplay_loop.sh` |

The `.bhn` file is a tiny self-describing binary that **both** Go and Python
read/write, so weights round-trip losslessly between training and search. A Go
golden test (`aznet_test.go`) pins Go's forward pass to PyTorch's within 2e-3.

## Why this game is a good fit for self-play

The hardest part of AlphaZero is normally the **value target**: `z` is the final
outcome of a self-play game, a high-variance Monte-Carlo estimate that needs many
games to denoise. Here it's nearly free. With frontier `K`, every self-play game's
tail (≤K empties) is solved **exactly**, so the final margin `z` is the exact value
of the line that was played — essentially zero variance. Self-play is then only
doing two jobs: generating on-policy positions in the ply 6–8 gap (which we can't
afford to enumerate) and letting MCTS sharpen the policy there.

Two facts make the loop work:

1. **MCTS is a policy-improvement operator.** The root visit distribution `π ∝ N(a)`
   after search is better than the raw net policy `p`. Training `p → π` improves the
   net; the improved net makes the next search better; repeat. That's policy iteration.
2. **The value tail is exact** (above), so `z` is a clean regression target.

## The self-play loop

```
        aznet.bhn ──► cmd/selfplay ──► iterN.jsonl ──► train_selfplay.py ──► aznet.bhn'
           ▲          (net+MCTS plays,   {cells,           (warm-start,          │
           │           records π and z)   visits, z}        π-target, z-target)  │
           └──────────────────────── eval_solved / mcts_eval ◄───────────────────┘
```

Exploration (critical, or self-play collapses to one line):
- **Dirichlet noise** on the root priors (`-alpha 0.5 -eps 0.25`) — forces search to
  try moves the net underrates; implemented in `mcts.go` (`addDirichletNoise`).
- **Temperature move sampling** — the played opening move is sampled `∝ visits`, not
  argmax, for the first `-tempmoves` plies; implemented in the `cmd/selfplay` driver.

We use "simple continuous" iteration (à la AlphaZero 2018): each iteration's net
becomes the next generator; `selfplay_loop.sh` keeps a per-iteration `.bhn` backup so
a bad step can be rolled back.

## Running it

```sh
# 0. Supervised warm start (once): net from the opening book.
cd black-hole-py && uv run python scripts/train_az_net.py --epochs 12

# 1..N. Self-play iterations (generate → train → eval), replay window of 2:
for i in $(seq 1 10); do scripts/selfplay_loop.sh $i 500 300; done

# Ad-hoc pieces:
cd black-hole-go
./bin/selfplay   -weights pkg/blackhole/weights/aznet.bhn -games 300 -sims 200 -k 10 -workers 5 -out sp.jsonl
./bin/eval_solved -weights pkg/blackhole/weights/aznet.bhn -plies 6,7,8 -perply 30
./bin/mcts_eval   -net -budgets 200,800 -positions 120        # ply 0–5 vs book
```

Tips:
- Go tools take `-weights <file>` so the loop needs **no Go rebuild** between
  iterations. Only rebuild `solver6.wasm` (`cd black-hole-ts && npm run build:solver`)
  when you want the browser app to pick up new weights (they're embedded).
- **Cost knob:** self-play spends almost all its time in frontier solves. A lower `-k`
  during generation is far cheaper (10 empties ≈ 6 ms vs 12 ≈ 85 ms) and keeps the
  value tail exact, just a couple plies later. Production play uses `K=12`.
- Self-play parallelizes across games (`-workers`); the solver's transposition table
  is lockless/atomic, so concurrent solves are safe and the shared TT warms up.

## Measuring progress

- **Gap (ply 6–8)** — `eval_solved` is the north star: it solves each sampled position
  exactly (two solves/position) and reports optimal% / flip% / regret where self-play
  is supposed to help. Evaluating the gap is affordable (hundreds of solves) even
  though *labeling* it is not (millions).
- **Opening (ply 0–5)** — `mcts_eval -net` guards against regressions vs the book.

### Reference baseline

Fixed-protocol, uncapped gap eval (post final-move-selection-by-visit-count and
honest-MaxMillis fixes):

```sh
./bin/eval_solved -plies 6,7,8 -perply 200 -sims 400 -k 12 -seed 7 -maxmillis 0 \
  -jsonl eval/champion_n600.jsonl
```

Uncapped + fixed sims means the result is a pure function of the seed — reproducible,
machine-independent.

| ply | n | optimal% | flip% | mean regret | proven roots |
|---|---|---|---|---|---|
| 6 | 200 | 89.5% [84.5, 93.0] | 5.5% [3.1, 9.6] | 0.110 | 0 |
| 7 | 200 | 99.0% [96.4, 99.7] | 0.0% [0.0, 1.9] | 0.010 | 0 |
| 8 | 200 | 100.0% [98.1, 100.0] | 0.0% [0.0, 1.9] | 0.000 | 200 |
| ALL | 600 | 96.2% [94.3, 97.4] | 1.8% [1.0, 3.3] | 0.040 | |

(95% Wilson CIs. At ply 8 every root is proven by search.)

`eval/champion_n600.jsonl` is checked in for paired comparison: future net or
search changes should re-run the same command (same seed) and join the new output
on `line` against this file, then inspect discordant positions (flip flipped, or
regret changed) rather than re-deriving pass/fail from aggregate rates alone.

This baseline supersedes the older "73.3% optimal / 14.2% flip" figure, which was
measured at n=90 (30/ply) under the old 64-sim-stride time cap that overshot its
2s budget to 4–5s/move.

Tip: play quality at this selection rule improves monotonically with sims
(measured uncapped, n=40/cell: 200→800 sims moves 87.5%→95.0% optimal), so at
inference time the wall-clock budget — not a net ceiling — is the binding
constraint.

### Time-capped (in-app) strength

Same protocol but wall-clock-capped, native binary (browser WASM is ~1.7-2.3x
slower, so the native caps below approximate 2x-larger browser budgets):

| native cap / sims | ≈ browser budget | optimal% | flip% | regret |
|---|---|---|---|---|
| 750 ms / 400 | ~1.5 s (old shipped default) | 77.5% | 11.2% | 0.278 |
| 2500 ms / 2000 | ~5 s (shipped since 2026-07) | 84.0% | 8.2% | 0.187 |
| uncapped / 400 | (~30 s/move in WASM) | 96.2% | 1.8% | 0.040 |

The cap, not sims, is the binding constraint at the gap plies: one simulation
there can include an ~85 ms exact frontier solve. The app ships
`sims: 2000, maxMillis: 5000` (black-hole-ts App.tsx).
