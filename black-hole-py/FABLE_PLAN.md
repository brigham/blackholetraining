# Implementation Plan: Black Hole Training Improvements

This plan was produced after a full investigation of the codebase. It is written to be
self-contained: all necessary context, file paths, and design decisions are stated explicitly.
Follow the phases in order — each phase is independently shippable and verifiable.

---

## Background (read this first)

### The projects

- **`black-hole-py`** (this repo): trains MaskablePPO agents to play Black Hole.
  - Game engine: `black_hole_env/envs/njit2_mutable_black_hole_game.py` (numba), re-exported
    by `black_hole_env/envs/mutable_black_hole_game.py`.
  - Gen1 pipeline: `train.py` → `BlackHoleEnv` (`black_hole_env/envs/black_hole_world.py`),
    MLP policy, obs = 21-vector of signed cell values, perspective-inverted by
    `black_hole_env/wrappers/opponent_wrapper.py`.
  - Gen2 pipeline: `train2.py` → `BlackHolePlaneEnv`
    (`black_hole_env/envs/black_hole_plane_env.py`), CNN policy
    (`black_hole/cnn.py`), obs = 23×6×6 binary planes, absolute perspective + turn plane,
    wrapped by `black_hole_env/wrappers/plane_opponent_wrapper.py`.
  - Shared training utilities: `black_hole/training.py`.
  - Minmax (numba): `black_hole/numba_minmax.py` via `black_hole/minmax.py`.
  - Heuristic bots: `black_hole/bots.py` (`ParameterizableBot` and presets).
  - Evaluation ladder: `minmax_eval.py` (plays a model vs `ParameterizableBot` at
    decreasing `starting_depth` 10→1).
- **`../black-hole-ts`** (sibling dir, i.e. `/Users/brigham/Development/blackholetraining/black-hole-ts`):
  React/Vite web app that runs exported models with onnxruntime-web (WASM).
  - Game logic: `src/black_hole_game.ts`.
  - Model inference: `src/modelService.ts` — has one `ArchHandlers` entry per model
    architecture (`ARCH_128_x_128` for gen1, `ARCH_CNN_23_6_6` for gen2). Each handler
    builds the input tensor to match the training env exactly and argmaxes masked logits.
  - Export path: `scripts/export_to_web.py` (py repo) → ONNX → ORT → copies to
    `../black-hole-ts/public/`.
- **`../black-hole-go`**: Go solver. Reference only — do not modify. See
  `pkg/blackhole/board.go` for the "safe piece" scoring described below.

### The game and the rule modification ("safe-piece scoring")

Black Hole: a triangular board of 21 cells (rows of 1..6). Players alternate placing
tiles 1,1,2,2,...,10,10 (P1 positive, P2 negative). After 20 moves one cell is empty
(the black hole); tiles adjacent to it are "sucked in" and count against their owner.

The engine already uses an **outcome-equivalent reformulation**: a tile *banks* its value
for its owner the moment it has zero empty neighbors ("locked in" / "safe"). At game end,
banked score == final score under the real rules (both totals are 55, so larger locked-in
sum ⇔ smaller sucked-in sum, identical margin). The njit2 board maintains this score
incrementally (`open_arr` tracks empty-neighbor counts; when a cell's count hits 0 its
value is added to `score`).

The Go solver exploits this further (`board.go`, `SAFE_SENTINEL_IDX` in the Zobrist hash):
once a piece is safe, **its identity no longer matters** — only the banked score does.
Key invariant: a safe piece can never become unsafe (neighbors only fill up), so the state
`(open pieces, empty cells, banked score, whose turn)` is fully Markov-sufficient.

**The NN observation does not use this abstraction yet. Porting it is Phase 2 — the
centerpiece of this plan.**

### Why current models are weak (findings)

1. Default training opponent is **pure random** (`get_plane_opponent_action` in
   `plane_opponent_wrapper.py`; the smart-endgame branch is commented out).
2. Tiny budget: hardcoded `model.learn(200_000)` on a single env (~20k games).
3. Bug: `train2.py:53` does not pass `ent_coef=args.ent_coef, gamma=args.gamma` to
   `MaskablePPO(...)` even though the CLI accepts them and `save_provenance` records them.
4. `BlackHoleCNN` uses BatchNorm — SB3 collects rollouts in eval mode and trains in train
   mode, so BatchNorm statistics mismatch destabilizes PPO.
5. Gen2 has no symmetry augmentation (gen1 has `AugmentationWrapper`; the triangle has 6
   symmetries).
6. `best_model` selection uses 30 eval episodes vs the random-ish pool — noisy.
7. Sparse mode rewards draw +0.5 (half a win); should be 0.

---

## Phase 1 — Quick correctness fixes (small, do first)

### 1.1 Pass hyperparameters in train2.py

In `train2.py`, the `else` branch creating the model must become:

```python
model = MaskablePPO("CnnPolicy", env,
                    policy_kwargs=policy_kwargs,
                    learning_rate=3e-4,
                    ent_coef=args.ent_coef,
                    gamma=args.gamma,
                    batch_size=64,
                    n_steps=2048)
```

### 1.2 Add `--total-timesteps` CLI arg

In `black_hole/training.py::add_common_train_args`, add:

```python
parser.add_argument("--total-timesteps", type=int, default=200_000,
                    help="Total environment steps to train for.")
```

Use `args.total_timesteps` in place of the hardcoded `200_000` in both `train.py` and
`train2.py` (both the `model.learn(...)` call and the `steps_trained=` argument of
`save_provenance`).

### 1.3 Remove BatchNorm from the CNN

In `black_hole/cnn.py`, delete the three `nn.BatchNorm2d(...)` layers (keep Conv/ReLU).
Do NOT replace with LayerNorm unless asked — plain removal is the safe minimal change.
Note: this changes the architecture, so old gen2 checkpoints can't be resumed with the new
class; that's acceptable (new models get new version names via `resolve_model_name`).

### 1.4 Draw reward

In both `black_hole_env/envs/black_hole_world.py::step` and
`black_hole_env/envs/black_hole_plane_env.py::step`, change the sparse terminal reward
mapping from `0.5` for a draw to `0.0`:

```python
reward = -1.0 if reward < 0 else 1.0 if reward > 0 else 0.0
```

Also update `run_inference_loop` in `black_hole/training.py`: the sparse branch counts a
draw as `total_reward` in `(0, 0.5]`; with draw=0.0 the win/draw thresholds simplify —
classify `> 0` win, `< 0` loss, else draw (same as the non-sparse branch; you can collapse
the two branches into one).

**Verify Phase 1:** `./run_tests.sh` passes; then a smoke run:
`uv run train2.py --total-timesteps 4096 --skip-training` should still work, and
`uv run train2.py --total-timesteps 4096` should train briefly and save a model + JSON
provenance whose `hyperparameters` now honestly reflect what was used.

---

## Phase 2 — Safe-piece observation (the requested rule-modification port)

Goal: make states that differ only in the identity of locked-in (safe) pieces produce the
**identical observation**, mirroring the Go solver's SAFE_SENTINEL trick. This is purely an
observation-encoding change; rules, rewards, and action space are untouched, and it is
outcome-equivalent (see Background).

Apply to the gen2 plane env only (gen1 is legacy).

### 2.1 New observation spec (26 float planes, 6×6)

| Plane(s) | Meaning |
|---|---|
| 0–9   | P1 *open* pieces of value 1..10 (open = at least one empty neighbor) |
| 10–19 | P2 *open* pieces of value 1..10 |
| 20    | Empty playable cells |
| 21    | Valid board mask (static lower triangle) |
| 22    | Current turn (all 1s if P1 to move, else all 0s) |
| 23    | P1 safe cells (occupied by P1, zero empty neighbors) — value identity hidden |
| 24    | P2 safe cells |
| 25    | Banked score, constant plane filled with `score / 55.0` (range −1..1) |

A safe piece appears ONLY in plane 23/24, never in planes 0–19.

### 2.2 Env changes (`black_hole_env/envs/black_hole_plane_env.py`)

- Constructor: `self.observation_space = spaces.Box(low=-1, high=1, shape=(26, 6, 6), dtype=np.float32)`.
- The board exposes what's needed: `self.board.dangerous_cells` (signed values, 21-vector)
  and `self.board._open` (empty-neighbor counts, 21-vector) — both properties exist on the
  njit2 `Board`. Add a public `open_counts` property alias next to `dangerous_cells` in
  `njit2_mutable_black_hole_game.py` rather than using `_open` from outside.
- In `_get_obs()`:

```python
cells = np.asarray(self.board.dangerous_cells)
opens = np.asarray(self.board.open_counts)
safe = (opens == 0) & (cells != 0)

cells_grid = np.zeros((6, 6), dtype=np.float32)
cells_grid[np.tril_indices(6)] = cells
safe_grid = np.zeros((6, 6), dtype=bool)
safe_grid[np.tril_indices(6)] = safe

open_grid = np.where(safe_grid, 0.0, cells_grid)   # identity hidden for safe pieces
player1_planes = [(open_grid == i).astype(np.float32) for i in range(1, 11)]
player2_planes = [(open_grid == -i).astype(np.float32) for i in range(1, 11)]
valid_plane = np.tri(6, 6, dtype=np.float32)
empty_plane = ((cells_grid == 0) & (valid_plane == 1)).astype(np.float32)
turn_plane = np.full((6, 6), 1.0 if self.board.next_move() > 0 else 0.0, dtype=np.float32)
p1_safe_plane = (safe_grid & (cells_grid > 0)).astype(np.float32)
p2_safe_plane = (safe_grid & (cells_grid < 0)).astype(np.float32)
score_plane = np.full((6, 6), self.board.score() / 55.0, dtype=np.float32)
```

  Stack in the order of the table above. CAUTION for sparse mode: `board.score()` returns 0
  mid-game when `_sparse_scoring=True` (see `board_score` in njit2). The score plane must
  use the *banked* score regardless, so expose the raw banked value: add a
  `banked_score` property on `Board` returning `self._data[3][2]` and use that here.
- Plane-index constants at the top of the file: keep 0–22 as-is, add
  `P1_SAFE_PLANE = 23`, `P2_SAFE_PLANE = 24`, `SCORE_PLANE = 25`.
- `action_masks()` is unchanged (already derived from raw cells).

### 2.3 Versioning

- In `black_hole_env/__init__.py`, find the `gymnasium.register` calls. Register the
  updated class as `black_hole_env/BlackHolePlaneEnv-v1`. If old gen2 checkpoints must
  remain loadable for `--opponent-models`, keep v0 by snapshotting the old `_get_obs`
  behavior behind a constructor flag (e.g. `obs_version=0|1`, registered with different
  kwargs) — prefer this over duplicating the class.
- `train2.py`: switch all three `gym.make(...)` call sites to `-v1`, and the
  `env_id` passed to `save_provenance`.
- Opponent pool note: old gen2 opponents loaded via `--opponent-models` will receive v1
  observations and mispredict. That is acceptable for opponents (they just play worse),
  but print a warning in `load_opponents` if a loaded model's `observation_space.shape`
  differs from the training env's.

### 2.4 Web (TS) handler — MUST ship together with first exported v1 model

In `../black-hole-ts/src/modelService.ts`:

- Add `'ARCH_CNN_26_6_6'` to `ModelArch`.
- Add an `ARCH_HANDLERS['ARCH_CNN_26_6_6']` entry. `prepareInput` mirrors 2.1 exactly:
  - Compute per-cell "safe": cell occupied AND no empty neighbor; use the existing
    `around(row, col)` generator from `src/black_hole_game.ts`.
  - Compute banked score: sum of safe-cell values, P1 positive minus P2 absolute — i.e.
    reuse `_lockedInScore()` logic (it is currently a private method returning
    `{player1, player2}`; banked = `player1 - player2`). Make a small public method
    `lockedInDiff()` on `Board` instead of duplicating the loop.
  - Tensor shape `[1, 26, 6, 6]`, score plane = `banked / 55.0`.
  - `processOutput` is identical to the `ARCH_CNN_23_6_6` one — extract that function and
    share it.
- When the first v1 model is exported, add its entry to `MODELS` with the new arch tag.

### 2.5 Tests

- Python: add `black_hole_env/envs/black_hole_plane_env_test.py` (follow the style of the
  existing `*_test.py` files; `run_tests.sh` shows how tests are run) covering:
  - A constructed position where a known cell is safe: assert its value plane is 0 there,
    safe plane is 1 there, and the score plane equals banked/55.
  - Full random playout: at every step, sum over planes 0–19 + safe planes + empty plane
    equals the 21 valid cells exactly once each.
  - Terminal position: score plane × 55 equals `board.score()` (non-sparse board).
- TS: if the project has tests, mirror the first check; otherwise verify manually (2.7).

### 2.6 Training & export

- Train a model: `uv run train2.py --total-timesteps 2000000 --heuristic-models SmartEdgeHuggerBot EvenSmarterEdgeHuggerBot --jiggle-steps 4` (adjust per Phase 3 if done).
- Export: `uv run scripts/export_to_web.py <model_name>` (copies the `.ort` into
  `../black-hole-ts/public/`).

### 2.7 Verification

- `uv run scripts/test_onnx.py` style check: compare ONNX output vs PyTorch policy output
  on a batch of v1 observations (look at the existing script and adapt if it hardcodes the
  old shape).
- Web: `npm run dev` in `black-hole-ts`, play a game against the new model, confirm legal
  moves and sane play. Cross-check one position: log the 26×6×6 tensor in TS and compare
  with `env._get_obs()` for the same move sequence in Python (they must match exactly).
- Strength: `uv run minmax_eval.py models/<model_name>.zip` — record how deep into the
  ladder it gets vs a pre-change baseline model.

---

## Phase 3 — Stronger opponents and self-play during training

### 3.1 Better default opponent pool

In `train2.py`, when neither `--opponent-models` nor `--heuristic-models` is given,
default `all_opponents` to a heuristic ladder instead of empty (empty ⇒ pure random):

```python
if not all_opponents:
    all_opponents = load_opponents([], ["SmartEdgeHuggerBot", "EvenSmarterEdgeHuggerBot",
                                        "FairAndBalancedEdgeHuggerBot"])
```

Keep pure-random reachable via a `--random-opponent` flag if desired.

### 3.2 Self-play snapshot callback

Add to `black_hole/training.py`:

```python
from stable_baselines3.common.callbacks import BaseCallback

class SelfPlaySnapshotCallback(BaseCallback):
    """Every `freq` steps, snapshot the current policy and add it to the opponent pool."""
    def __init__(self, pool: list, freq: int = 100_000, max_snapshots: int = 5):
        super().__init__()
        self.pool, self.freq, self.max_snapshots = pool, freq, max_snapshots
        self._snapshots = []

    def _on_step(self) -> bool:
        if self.num_timesteps > 0 and self.num_timesteps % self.freq == 0:
            import copy, io
            buf = io.BytesIO()
            self.model.save(buf)
            buf.seek(0)
            snap = type(self.model).load(buf, device=self.model.device)
            self._snapshots.append(snap)
            self.pool.append(snap)
            if len(self._snapshots) > self.max_snapshots:
                old = self._snapshots.pop(0)
                self.pool.remove(old)
        return True
```

Wire it in `train2.py`: pass `all_opponents` (the same list object the
`OpponentPoolManager` holds) and combine with the eval callback via a `CallbackList`.
IMPORTANT: `OpponentPoolManager.reset` does `random.choice(self.opponent_models)` on the
shared list, so appending is picked up automatically — verify the eval env gets its own
pool list (it should keep using only the fixed opponents, otherwise eval becomes
non-stationary; construct a *copy* of the list for the eval env's `OpponentPoolManager`).

### 3.3 Vectorized envs

In `train2.py`, replace the single training env with `make_vec_env`-style construction:
build a `env_fn()` closure that applies the full wrapper stack and use
`stable_baselines3.common.vec_env.SubprocVecEnv([env_fn] * 8)`. MaskablePPO supports vec
envs; `action_masks` propagate via the `ActionMasker`-compatible `action_masks()` method
on the wrapper (sb3-contrib discovers it through `env.action_masks()` — confirm with a
1k-step smoke run before a long one). Numba JIT warms per process; first reset per worker
will be slow — that's expected. Keep `n_steps=2048` per env (total batch 8×2048).

**Verify Phase 3:** train ~2M steps with the new defaults, then `minmax_eval.py` ladder —
expect a clear improvement over the Phase 2 baseline. Also confirm
`logs/results2/evaluations.npz` shows monotone-ish improvement (no collapse, which would
suggest the self-play pool destabilized things; if so, lower snapshot freq or cap pool).

---

## Phase 4 — Evaluation hygiene (optional but cheap)

- Periodic ladder eval: a callback every ~250k steps that runs a short (10-round,
  depth 8) `ParameterizableBot` match and logs win-rate to TensorBoard
  (`self.logger.record(...)`). Select "best" on this, not on reward vs the training pool.
- In `run_inference_loop` (`black_hole/training.py`), use `deterministic=True` so printed
  win rates are comparable to eval-callback numbers.

---

## Out of scope (deliberately)

- **Solver distillation / AlphaZero-style training**: highest ceiling, but a separate
  project (generate perfect-play dataset from the Go solver, supervised pretrain). Don't
  start it as part of this plan.
- ~~Symmetry augmentation for the plane env (6 triangle symmetries)~~: implemented in `PlaneAugmentationWrapper` (see `SYMMETRY_PLAN.md`).
- Any changes to `black-hole-go`.

## Ground rules for the implementing agent

- Run `./run_tests.sh` after every phase.
- Don't commit `logs/`, `video/`, or modified `.zip`/`.npz` artifacts; commit code +
  tests only, one commit per phase.
- The repo has uncommitted work in progress (jiggle/fairness changes in both envs and
  `training.py`) — build on top of it, do not revert it.
- If the v1 observation in TS and Python disagree on any position, stop and fix before
  training long runs; an encoding mismatch silently produces a "weak" web model.
