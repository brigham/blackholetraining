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
