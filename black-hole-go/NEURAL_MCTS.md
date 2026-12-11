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
| Embedded weights | `pkg/blackhole/weights/` (`aznet.bhn`, `alphahole.bhn`, `alphahole2.bhn`) |
| Supervised training (book) | `black-hole-py/scripts/train_az_net.py` |
| Self-play data generation | `cmd/selfplay` |
| Self-play training | `black-hole-py/scripts/train_selfplay.py` |
| Gap eval (ply 6–8, solver truth) | `cmd/eval_solved` |
| Book eval (ply 0–5) | `cmd/mcts_eval` |
| One iteration, end to end | `black-hole-py/scripts/selfplay_loop.sh` |

The `.bhn` file is a tiny self-describing binary that **both** Go and Python
read/write, so weights round-trip losslessly between training and search. A Go
golden test (`aznet_test.go`) pins Go's forward pass to PyTorch's within 2e-3.

## Released weights

The Hugging Face model cards include the architecture, training notes, and
license for each release. These files are the weights used by the six-row game.

| Opponent | Hugging Face | Architecture | Go self-play flags |
| --- | --- | --- | --- |
| Singularity | [aznet.bhn](https://huggingface.co/brighamb/black-hole-singularity) | `plain` | `-k 12` |
| AlphaVoid | [alphahole.bhn](https://huggingface.co/brighamb/black-hole-alphavoid) | `plain-v8-o2` | `-k 1 -tanh -vscale 2` |
| AlphaVoid II | [alphahole2.bhn](https://huggingface.co/brighamb/black-hole-alphavoid-ii) | `res4x48-v8-o2` | `-k 1 -tanh -vscale 2` |

Pass a downloaded `.bhn` to `cmd/selfplay` with `-weights`. For example, from
the repository root:

```sh
uvx hf download brighamb/black-hole-alphavoid-ii alphahole2.bhn --local-dir ./weights
cd black-hole-go
go run ./cmd/selfplay -weights ../weights/alphahole2.bhn -games 1 -sims 16 \
  -k 1 -tanh -vscale 2 -out selfplay.jsonl
```

The `.bhn` files also support a training warm start. For AlphaVoid and AlphaVoid
II, pass `--init` and the matching `--arch` to `black-hole-py/scripts/alphahole.py`.
Singularity can warm-start `black-hole-py/scripts/train_selfplay.py` with `--init`.
Resuming an existing run with optimizer state requires its PyTorch checkpoint
and run data.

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
  value tail exact, just a couple plies later. On the site, Singularity uses
  `K=12`; AlphaVoid (the AlphaHole net) uses pure `K=1`.
- Self-play parallelizes across games (`-workers`); the solver's transposition table
  is lockless/atomic, so concurrent solves are safe and the shared TT warms up.

## Measuring progress

- **Gap (ply 6–8)** — `eval_solved` is the north star: it solves each sampled position
  exactly (two solves/position) and reports optimal% / flip% / regret where self-play
  is supposed to help. Evaluating the gap is affordable (hundreds of solves), and
  *labeling* it is too when sampled on-policy (`cmd/gap_label`): ~330 vCPU-hours per
  20k positions/ply, vs ~16,000 vCPU-hours for the full ply-5 book.
- **Opening (ply 0–5)** — `mcts_eval -net` guards against regressions vs the book.

### Reference baseline

Fixed-protocol, uncapped gap eval. Current net: **gap-distilled** (2026-07-04),
trained on book + 17k exact on-policy gap labels (2k ply-6 / 5k ply-7 / 10k ply-8
from `cmd/gap_label`, via `train_az_net.py --extra`; raw label JSONL in
`opening-book/gap-labels/`):

```sh
./bin/eval_solved -plies 6,7,8 -perply 200 -sims 400 -k 12 -seed 7 -maxmillis 0 \
  -jsonl eval/gapnet_n600.jsonl
```

Uncapped + fixed sims means the result is a pure function of the seed — reproducible,
machine-independent.

| ply | n | optimal% | flip% | mean regret | proven roots |
|---|---|---|---|---|---|
| 6 | 200 | 92.0% [87.4, 95.0] | 5.5% [3.1, 9.6] | 0.080 | 0 |
| 7 | 200 | 98.5% [95.7, 99.5] | 0.0% [0.0, 1.9] | 0.015 | 0 |
| 8 | 200 | 100.0% [98.1, 100.0] | 0.0% [0.0, 1.9] | 0.000 | 200 |
| ALL | 600 | 96.8% [95.1, 98.0] | 1.8% [1.0, 3.3] | 0.032 | |

(95% Wilson CIs. At ply 8 every root is proven by search.)

Versus the previous book-only net (`eval/champion_n600.jsonl`, kept for provenance:
96.2% optimal / 1.8% flip): uncapped the difference is not significant (McNemar on
discordant positions 12 vs 8, p=0.50), but **capped at 2500 ms the gap-distilled net
wins decisively — 89.0% vs 84.0% optimal, 6.2% vs 8.2% flip (52 vs 22 discordant,
p=0.0006)** — better priors need fewer expensive frontier-solve sims. Opening play
at the same cap also improved (mcts_eval, 300 paired book positions: 82.0%/10.0%
vs 79.0%/11.7% optimal/flip), though the *raw* book-policy top-1 dips ~0.5–2.4 pt
at plies 4–5; search more than compensates.

`eval/gapnet_n600.jsonl` is checked in for paired comparison: future net or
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

| native cap / sims | ≈ browser budget | net | optimal% | flip% | regret |
|---|---|---|---|---|---|
| 750 ms / 400 | ~1.5 s (old shipped default) | book-only | 77.5% | 11.2% | 0.278 |
| 2500 ms / 2000 | ~5 s (shipped since 2026-07) | book-only | 84.0% | 8.2% | 0.187 |
| 2500 ms / 2000 | ~5 s (shipped since 2026-07) | **gap-distilled** | **89.0%** | **6.2%** | 0.113 |
| uncapped / 400 | (~30 s/move in WASM) | gap-distilled | 96.8% | 1.8% | 0.032 |

The cap, not sims, is the binding constraint at the gap plies: one simulation
there can include an ~85 ms exact frontier solve. The app ships
`sims: 2000, maxMillis: 5000` (black-hole-ts App.tsx).

## Changelog

Dated log of the 2026-07 audit-and-improve pass (narrative version:
`docs/mcts-journey-2.md`). One entry per commit; all "better/worse" claims are
paired on the seed-7 n=600 protocol unless noted.

- **2026-07-02 `4868d37`** — Final move selection switched from argmax mean-Q
  to argmax visit count (winner's-curse fix); proven exact values override the
  visit leader. MaxMillis now checked every simulation (was every 64, which
  overshot a 2 s cap to 4–5 s/move whenever sims hit the solve frontier).
  Same-conditions A/B on 90 positions: 84.4→86.7% optimal, 8.9→5.6% flip.
- **2026-07-02 `2052d64`** — `eval_solved -jsonl` writes one record per
  evaluated position (join key: `line`) so runs can be compared pairwise
  (McNemar on discordant positions) instead of by aggregate rates.
- **2026-07-02 `3518908`** — Reference protocol established (plies 6–8,
  200/ply, sims 400, seed 7, uncapped ⇒ seed-deterministic) and baseline
  checked in. Book-only net: 96.2% optimal / 1.8% flip overall — superseding
  the published "73.3% / 14.2%", which was ply-6-only, n=30, under the broken
  cap. `eval/champion_n600.jsonl`.
- **2026-07-03 `cd2949d`** — App-side: `maxMillis` plumbed through to the
  worker; Singularity ships `sims: 2000, k: 12, maxMillis: 5000` (the honest
  cap had silently shortened the previous implicit 1.5 s budget). Refuted
  "200 sims beats 800" comment replaced with measured capped/uncapped numbers.
- **2026-07-03 `811c830`** — `cmd/gap_label`: on-policy sampler (truncated
  net-MCTS self-play, canonical-hash dedupe, seed-deterministic) + exact
  labeler (full-window per-child solves, book record format). Measured
  ~48 / 9.3 / 1.9 s per ply-6/7/8 position, flat in n, 0% dedupe hits ⇒
  20k/ply ≈ 330 vCPU-h (vs ~16,000 for the ply-5 book).
- **2026-07-04 `a19fb19`** — Gap-distilled net shipped: trained on book + 17k
  gap labels (2k/5k/10k at plies 6/7/8) in one supervised run
  (`train_az_net.py --extra ...`). Capped 2500 ms: 89.0/6.2 vs 84.0/8.2
  (52–22 discordant, p=0.0006); uncapped 96.8 vs 96.2 (n.s.); opening
  (mcts_eval, 300 positions, same cap) 82.0/10.0 vs 79.0/11.7. New baseline
  `eval/gapnet_n600.jsonl`; golden regenerated from the candidate's ONNX
  (now spans plies 0–8); solver6.wasm rebuilt. Labels in
  `opening-book/gap-labels/` (gitignored, GCS-bound like the book).
