# Implementation Plan: Symmetry Augmentation for the Plane Env (gen2)

This plan is self-contained. Follow the steps in order; do not modify anything not listed
here. It implements the item deferred in `FABLE_PLAN.md` ("Symmetry augmentation for the
plane env (6 triangle symmetries)").

---

## Background (read first, do not skip)

The Black Hole board is a triangle of 21 cells (rows of 1..6 cells). The triangle has a
6-element symmetry group (identity, two rotations, three reflections). A position
transformed by any of these symmetries is an equally valid, strategically identical
position, so showing the agent randomly-transformed views of each episode is free data
augmentation.

**Gen1 already has this.** `black_hole_env/wrappers/augmentation_wrapper.py` contains
`AugmentationWrapper`, which works on the gen1 env's flat 21-vector observation and
21-action space. Its mechanics, which we will reuse exactly:

- `AugmentationWrapper._generate_maps()` (a `@staticmethod`) returns a dict of six
  permutation arrays, one per transform name (`noop`, `rotate120`, `rotate240`,
  `flip_jk`, `flip_ij`, `flip_ik`). Each map `m` is 21 ints with the semantics
  `m[new_index] = old_index`, i.e. `transformed_obs = obs[m]`.
- On every `reset()` it picks one transform (uniformly via `self.np_random`) and keeps it
  for the whole episode.
- Observations are permuted with `obs[m]`, the agent's action is translated back to the
  real board with `real_action = m[action]`, and `action_masks()` returns
  `self.unwrapped.action_masks()[m]`.

**Gen2 differs only in shape.** `BlackHolePlaneEnv`
(`black_hole_env/envs/black_hole_plane_env.py`) has:

- Observation `(C, 6, 6)` planes — `C` is 23 for `obs_version=0` or 26 for
  `obs_version=1`. The 21 triangle cells are embedded into the lower triangle of each
  6×6 plane via `cells_as_grid[np.tril_indices(6)] = cells` — i.e. triangle cell `n`
  (0..20) lives at flat grid index `tril_r[n]*6 + tril_c[n]`.
- Action space `Discrete(36)` over the flattened 6×6 grid; the 15 upper-triangle indices
  are never valid (the env returns reward −100 if one is played).

So a triangle symmetry on the plane env is just the gen1 21-permutation **lifted to a
36-permutation** that permutes the 21 in-triangle grid indices among themselves and is
the identity on the 15 out-of-triangle indices. Applied as a flat-index permutation, it
is automatically correct for every plane:

- The 20 piece-value planes, the empty plane, and (v1) the two safe planes are spatial →
  permuted like the board.
- The valid-board-mask plane (`np.tri(6,6)`) is invariant (the permutation maps triangle
  cells to triangle cells).
- The turn plane and (v1) score plane are constant-filled → permutation is a no-op.

Therefore: apply the same permutation uniformly to **all** planes. Do NOT special-case
any plane.

**Wrapper ordering matters.** The training stack in `train2.py::build_env_fn` is
(inner → outer): `BlackHolePlaneEnv` → `OpponentPoolManager` → `PlaneOpponentWrapper` →
`RecordEpisodeStatistics`. The new wrapper goes **outside `PlaneOpponentWrapper` and
inside `RecordEpisodeStatistics`**. Reason: the opponent policy inside
`PlaneOpponentWrapper` receives the inner (untransformed) observation and queries
`env.unwrapped.action_masks()` and `info['board']` — all untransformed, so opponents
(heuristic bots, loaded models) are completely unaffected. Only the learning agent sees
the transformed view. This mirrors how gen1 `train.py` stacks
`AugmentationWrapper(OpponentWrapper(...))`, and is covered by the existing test
`test_AugmentationWrapper_wraps_OpponentWrapper` in
`black_hole_env/wrappers/augmentation_wrapper_test.py`.

**No web/TS or export changes.** Augmentation is training-time only; the model still
consumes standard observations at inference. `scripts/export_to_web.py`,
`modelService.ts`, `minmax_eval.py`, and `LadderEvalCallback` are untouched.

---

## Step 1 — New wrapper

Create `black_hole_env/wrappers/plane_augmentation_wrapper.py`:

```python
import gymnasium
import numpy as np

from black_hole_env.wrappers.augmentation_wrapper import AugmentationWrapper

GRID_SIZE = 6
N_ACTIONS = 36


def lift_to_grid_maps() -> dict[str, np.ndarray]:
    """Lift the 21-cell triangle permutations to 36-cell flattened-grid permutations.

    Triangle cell n (0..20) lives at flat grid index tril_r[n]*6 + tril_c[n]; the 15
    out-of-triangle indices map to themselves.
    """
    tril_r, tril_c = np.tril_indices(GRID_SIZE)
    grid_idx = tril_r * GRID_SIZE + tril_c
    maps = {}
    for name, m21 in AugmentationWrapper._generate_maps().items():
        m36 = np.arange(N_ACTIONS, dtype=np.int32)
        m36[grid_idx] = grid_idx[m21]
        maps[name] = m36
    return maps


class PlaneAugmentationWrapper(gymnasium.Wrapper):
    """
    Randomly applies one of six triangle symmetries (noop, rotate120, rotate240,
    flip_jk, flip_ij, flip_ik) to the (C, 6, 6) plane observation and the 36-cell
    action space for a full episode. Plane-env counterpart of AugmentationWrapper.
    """

    def __init__(self, env: gymnasium.Env, transform: str = None):
        super().__init__(env)
        self._transform_maps = lift_to_grid_maps()
        if transform is not None and transform not in self._transform_maps:
            raise ValueError(f"Invalid transform '{transform}'. Must be one of {list(self._transform_maps.keys())}.")
        self._fixed_transform = transform
        self._current_transform = transform or "noop"
        self._current_map = self._transform_maps[self._current_transform]

    def _transform_obs(self, obs: np.ndarray) -> np.ndarray:
        channels = obs.shape[0]
        return obs.reshape(channels, N_ACTIONS)[:, self._current_map].reshape(obs.shape)

    def reset(self, *, seed=None, options=None):
        obs, info = super().reset(seed=seed, options=options)
        if self._fixed_transform is not None:
            self._current_transform = self._fixed_transform
        else:
            transforms = list(self._transform_maps.keys())
            self._current_transform = self.np_random.choice(transforms)
        self._current_map = self._transform_maps[self._current_transform]
        info["augmentation.transform"] = self._current_transform
        return self._transform_obs(obs), info

    def step(self, action):
        real_action = int(self._current_map[action])
        obs, reward, terminated, truncated, info = super().step(real_action)
        info["augmentation.transform"] = self._current_transform
        return self._transform_obs(obs), reward, terminated, truncated, info

    def action_masks(self) -> np.ndarray:
        if hasattr(self.unwrapped, "action_masks"):
            return self.unwrapped.action_masks()[self._current_map]
        return np.ones(self.action_space.n, dtype=bool)
```

Notes on why this is correct (do not "improve" these):

- The map semantics are identical to gen1: `m[new] = old`, obs transformed with fancy
  indexing, actions translated with `m[action]`, masks with `masks[m]`.
- `obs.reshape(channels, 36)` is row-major, which matches `grid_idx = row*6 + col` —
  the same flattening the env's `_action_to_board_index` uses.
- The transform is chosen *after* `super().reset(seed=seed)` so `self.np_random` is the
  seeded RNG (same as gen1).
- `info["board"]` passes through untransformed — that is intentional; consumers of it
  (opponent policies) sit *inside* this wrapper.

## Step 2 — Export it

In `black_hole_env/wrappers/__init__.py`, add:

```python
from black_hole_env.wrappers.plane_augmentation_wrapper import PlaneAugmentationWrapper
```

## Step 3 — Wire into train2.py

1. Add a CLI flag in `train2.py` (after `add_common_train_args(parser)`, before
   `parser.parse_args()`):

```python
parser.add_argument("--no-augment", dest="augment", action="store_false",
                    help="Disable triangle-symmetry augmentation of training envs.")
```

   (Defaults to `augment=True`. Put it in `train2.py`, not `add_common_train_args` —
   gen1 `train.py` applies its own wrapper unconditionally and must not grow this flag.)

2. In `build_env_fn`, import `PlaneAugmentationWrapper` from `black_hole_env.wrappers`
   and insert it after `PlaneOpponentWrapper`, before `RecordEpisodeStatistics`:

```python
        env = PlaneOpponentWrapper(...)  # existing
        if args.augment:
            env = PlaneAugmentationWrapper(env)
        env = RecordEpisodeStatistics(env)
```

3. Do **not** wrap the eval env (`eval_env` in `main()`) or the inference env
   (`inf_env`). Eval must stay stationary and comparable to previous runs; a symmetry
   transform would only add variance, not information.

4. Provenance: in `black_hole/training.py::get_functional_args`, add to the returned
   dict:

```python
        "augment": getattr(args, "augment", None),
```

   Side effect to be aware of (acceptable, do not work around it): `resolve_model_name`
   compares current functional args against the parent model's provenance JSON;
   pre-existing JSONs lack the `augment` key, so resuming an old model with
   `--agent-model` will get a new subversion instead of overwriting. That is correct —
   the training regime changed.

## Step 4 — Tests

Create `black_hole_env/wrappers/plane_augmentation_wrapper_test.py`, in the same
unittest style as `augmentation_wrapper_test.py`. Required tests:

1. **Maps are valid permutations.** For each of the six maps from `lift_to_grid_maps()`:
   `sorted(m) == list(range(36))`; the 15 out-of-triangle indices (flat index `row*6+col`
   with `col > row`) satisfy `m[i] == i`; and the three triangle corners — flat indices
   `0` (cell 0,0), `30` (cell 5,0), `35` (cell 5,5) — map among `{0, 30, 35}`.

2. **Observation consistency, both obs versions.** For each transform name and for
   `obs_version` in (0, 1): create `BlackHolePlaneEnv(obs_version=...)` wrapped with
   `PlaneAugmentationWrapper(env, transform=name)`, reset with a seed, and play a full
   game choosing `valid = np.where(env.action_masks())[0]; action = valid[0]` each step.
   At every step assert the wrapped obs equals manually transforming the inner obs:
   `inner = env.unwrapped._get_obs()`, expected =
   `inner.reshape(C, 36)[:, m].reshape(C, 6, 6)` where `m` is the transform's map.
   Also assert plane `VALID_BOARD_MASK_PLANE` and plane `CURRENT_TURN_PLANE` are
   identical between wrapped and inner obs (invariance), and for v1 the `SCORE_PLANE`
   too (import the plane constants from `black_hole_env.envs.black_hole_plane_env`).

3. **No illegal moves through the mask.** With no fixed transform (random per episode),
   play 20 full episodes sampling uniformly from `np.where(env.action_masks())[0]`.
   Assert reward is never `-100` and `info["error"]` never appears. This proves mask and
   action translation are consistent.

4. **Stacks correctly over PlaneOpponentWrapper.** Mirror
   `test_AugmentationWrapper_wraps_OpponentWrapper`: build
   `PlaneAugmentationWrapper(PlaneOpponentWrapper(BlackHolePlaneEnv(), forced_player=1), transform="rotate120")`,
   reset with a seed, step a few mask-valid actions, and assert the episode completes
   without `-100` rewards and that `env.unwrapped.board` reflects untransformed play
   (e.g. `board.filled` advances by 2 per step — agent + opponent).

5. **Safe-plane transform (v1).** Play a v1 game until
   `((np.asarray(env.unwrapped.board.open_counts) == 0) & (np.asarray(env.unwrapped.board.dangerous_cells) != 0)).any()`
   (the loop in `black_hole_env/envs/black_hole_plane_env_test.py::test_safe_piece_hidden_in_value_planes`
   shows how), then assert the wrapped safe planes equal the permuted inner safe planes
   (this is implied by test 2 but assert it explicitly on planes `P1_SAFE_PLANE` /
   `P2_SAFE_PLANE` so a regression is named).

Run them with `uv run pytest black_hole_env/wrappers/plane_augmentation_wrapper_test.py`
(note: `run_tests.sh` points at a stale absolute path; run pytest directly). Also run the
existing suites you may have touched:
`uv run pytest black_hole_env/wrappers/ black_hole_env/envs/black_hole_plane_env_test.py`.

## Step 5 — Verification

1. All tests in Step 4 pass.
2. Smoke train (SubprocVecEnv + wrapper attribute forwarding): 
   `uv run train2.py --total-timesteps 4096` completes, saves a model and provenance
   JSON whose `hyperparameters.augment` is `true`, and prints **zero**
   "Agent made an illegal move." / "Opponent made an illegal move." lines. (sb3-contrib
   discovers `action_masks` via the wrapper chain; `RecordEpisodeStatistics` forwards
   unknown attributes to the inner wrapper, so the augmented masks are picked up — the
   smoke run is what confirms it.)
3. `uv run train2.py --total-timesteps 4096 --no-augment` also completes (flag works,
   provenance records `augment: false`).
4. (Optional, not required for merge) A/B strength check: two ~2M-step runs differing
   only in `--no-augment`, compared with `uv run minmax_eval.py models/<name>.zip`.

## Ground rules

- One commit, code + tests only. Do not commit `logs/`, `video/`, or `.zip`/`.npz`
  artifact changes (the repo has pre-existing dirty artifacts — leave them alone).
- Do not modify `augmentation_wrapper.py`, the gen1 `train.py` stack, the TS repo, or
  anything in `black-hole-go`.
- Do not change `BlackHolePlaneEnv` itself — this feature is wrapper-only.
- If test 2 fails for exactly one transform, the bug is almost certainly in the lift
  (`lift_to_grid_maps`), not in the gen1 maps (those are already tested) — fix there.
- When done, update `FABLE_PLAN.md`'s "Out of scope" section: remove the symmetry
  augmentation bullet (it is now implemented).
