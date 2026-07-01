import copy
import hashlib
import importlib.metadata
import io
import json
import os
import platform
import random
import re
import shlex
import subprocess
import sys
import tomllib
from argparse import BooleanOptionalAction, Namespace
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, NamedTuple, Optional

import gymnasium as gym
import torch
from sb3_contrib import MaskablePPO
from stable_baselines3.common.callbacks import BaseCallback

from black_hole import bots
from black_hole.bots import convert_legacy_move


PROVENANCE_SCHEMA_VERSION = 2
PENDING_RUN_PATH = Path("models/pending_run.json")


class OpponentPoolManager(gym.Wrapper):
    """Randomly selects an opponent from a pool at the start of each episode."""

    def __init__(self, env, opponent_models):
        super().__init__(env)
        self.opponent_models = opponent_models

    def reset(self, **kwargs):
        if self.opponent_models:
            self.env.unwrapped.active_opponent = random.choice(self.opponent_models)
        return self.env.reset(**kwargs)


def load_opponents(opponent_model_paths: list[str], heuristic_names: list[str],
                   expected_obs_shape=None) -> list:
    """Return combined list of neural network + heuristic opponents."""
    opponents = []
    for path in opponent_model_paths:
        print(f"Loading opponent model from {path}...")
        opp = MaskablePPO.load(path)
        if (expected_obs_shape is not None and
                hasattr(opp, "observation_space") and
                opp.observation_space.shape != expected_obs_shape):
            print(f"Warning: opponent model {path} has obs shape "
                  f"{opp.observation_space.shape}, expected {expected_obs_shape}. "
                  f"It will receive v1 observations and may play poorly.")
        opponents.append(opp)
    for spec in heuristic_names:
        opponents.append(bots.create_bot(spec))
    return opponents


def make_opponent_callback(all_opponents: list, fallback_fn: Callable) -> Callable:
    """Return an opponent action function that dispatches to the active opponent."""
    if not all_opponents:
        return fallback_fn

    def model_action_fn(obs, env, board=None, *args, **kwargs):
        active_model = getattr(env.unwrapped, 'active_opponent', all_opponents[0])
        if hasattr(active_model, 'get_opponent_action'):
            action = active_model.get_opponent_action(obs, env, board)
            if env.action_space.n == 36:
                return convert_legacy_move(action)
            return action
        action_masks = env.unwrapped.action_masks()
        action, _ = active_model.predict(obs, action_masks=action_masks, deterministic=True)
        return action

    return model_action_fn


def get_effective_opponent_configuration(
    args: Namespace,
    default_heuristic_models: tuple[str, ...] = (),
) -> dict:
    """Resolve requested opponent arguments into the pool the trainer will actually use."""
    model_paths = list(getattr(args, "opponent_models", []))
    heuristic_specs = list(getattr(args, "heuristic_models", []))
    if model_paths or heuristic_specs:
        mode = "configured_pool"
    elif default_heuristic_models and not getattr(args, "random_opponent", False):
        mode = "default_heuristic_pool"
        heuristic_specs = list(default_heuristic_models)
    else:
        mode = "random_fallback"

    return {
        "mode": mode,
        "model_paths": model_paths,
        "heuristic_specs": heuristic_specs,
    }


def add_common_train_args(parser) -> None:
    """Add the shared training CLI arguments to an ArgumentParser."""
    parser.add_argument("--opponent-models", type=str, nargs='+', default=[],
                        help="Path(s) to saved MaskablePPO model(s) to use as opponents.")
    parser.add_argument("--agent-model", type=str, default=None,
                        help="Path to a saved MaskablePPO model to continue training from.")
    parser.add_argument("--skip-training", action="store_true",
                        help="Skip training and jump straight to inference.")
    parser.add_argument("--jiggle-steps", type=int, default=0,
                        help="How many random steps to play before training.")
    parser.add_argument("--ent_coef", type=float, default=0.01,
                        help="Entropy coefficient for PPO")
    parser.add_argument("--gamma", type=float, default=0.99,
                        help="Discount factor for PPO")
    parser.add_argument("--heuristic-models", "--heuristic", type=str, nargs='+', default=[],
                        help="Bot specification (e.g., 'SmartEdgeHuggerBot' or 'ParameterizableBot:starting_depth=7')")
    parser.add_argument("--forced-player", type=int, default=None, choices=[None, 1, 2],
                        help="If set, which player the agent will play as.")
    parser.add_argument("--sparse-scoring", action=BooleanOptionalAction, default=False,
                        help="Whether to delay reward till end condition.")
    parser.add_argument("--total-timesteps", type=int, default=200_000,
                        help="Total environment steps to train for.")
    parser.add_argument("--random-opponent", action="store_true",
                        help="Use a pure random opponent instead of the default heuristic pool.")
    parser.add_argument("--regret-shaping", action=BooleanOptionalAction, default=False,
                        help="Replace the dense margin reward with regret shaping (reward = "
                             "drop in exact minimax value vs perfect play) where the solver/book "
                             "covers the position; falls back to dense margin elsewhere. Off by "
                             "default: the per-step exact solve is expensive.")
    parser.add_argument("--regret-max-empties", type=int, default=10,
                        help="Max empty cells a position may have for on-the-fly exact solving "
                             "during regret shaping. Lower = faster but less coverage.")
    parser.add_argument("--seed", type=int, default=None,
                        help="Random seed for the model, environments, and evaluation.")


def parse_model_name(name: str):
    """Parse a model name like 'base_v12b' into ('base', 12, 'b')."""
    match = re.search(r'^(.*)_v(\d+)([a-z]*)$', name)
    if match:
        return match.group(1), int(match.group(2)), match.group(3)
    return name, None, None


def increment_subversion(s: str) -> str:
    """Increment subversion letter: '' -> 'a', 'a' -> 'b', ..., 'z' -> 'aa'."""
    if not s:
        return 'a'
    if s == 'z':
        return 'aa'

    chars = list(s)
    for i in range(len(chars) - 1, -1, -1):
        if chars[i] < 'z':
            chars[i] = chr(ord(chars[i]) + 1)
            return "".join(chars)
        else:
            chars[i] = 'a'
    return "a" + "".join(chars)


def get_functional_args(args: Namespace) -> dict:
    """Extract arguments that affect model behavior/training."""
    agent_model = getattr(args, "agent_model", None)
    agent_path = Path(agent_model).resolve() if agent_model else None

    normalized_opponents = []
    opponent_models = getattr(args, "opponent_models", [])
    if opponent_models:
        for p in opponent_models:
            p_path = Path(p).resolve()
            if agent_path and p_path == agent_path:
                normalized_opponents.append("__SELF__")
            else:
                normalized_opponents.append(p)

    return {
        "opponent_models": sorted(normalized_opponents),
        "heuristic_models": sorted(getattr(args, "heuristic_models", [])),
        "jiggle_steps": getattr(args, "jiggle_steps", None),
        "ent_coef": getattr(args, "ent_coef", None),
        "gamma": getattr(args, "gamma", None),
        "forced_player": getattr(args, "forced_player", None),
        "sparse_scoring": getattr(args, "sparse_scoring", None),
        "augment": getattr(args, "augment", None),
        "total_timesteps": getattr(args, "total_timesteps", None),
        "random_opponent": getattr(args, "random_opponent", None),
        "regret_shaping": getattr(args, "regret_shaping", None),
        "regret_max_empties": getattr(args, "regret_max_empties", None),
        "seed": getattr(args, "seed", None),
        "ladder_eval_depth": getattr(args, "ladder_eval_depth", None),
        "ladder_eval_rounds": getattr(args, "ladder_eval_rounds", None),
        "ladder_eval_freq": getattr(args, "ladder_eval_freq", None),
    }


def _provenance_arg(provenance: dict, key: str):
    """Read an argument from either version of the provenance schema."""
    hyperparameters = provenance.get("hyperparameters", {})
    if key in hyperparameters:
        return hyperparameters[key]
    arguments = provenance.get("arguments", {})
    if key in arguments:
        return arguments[key]
    return provenance.get(key)


def resolve_model_name(args: Namespace, default_base_name: str) -> str:
    """
    Determine the next model name based on the starting point and arguments.

    1. If no agent_model: next available vX.
    2. If agent_model exists but no version: same as 1.
    3. If agent_model has version vX[s]:
       - If args match parent's provenance: use parent's name (overwrite).
       - If args differ: find next available subversion vX[s+1].
    """
    models_dir = Path("models")
    models_dir.mkdir(exist_ok=True)

    if not args.agent_model:
        base_name = default_base_name
        version = None
        subversion = None
    else:
        parent_path = Path(args.agent_model)
        base_name, version, subversion = parse_model_name(parent_path.stem)

    # 1 & 2: No version or no agent_model
    if version is None:
        # Find next available version for this base_name
        existing_versions = []
        for p in models_dir.glob(f"{base_name}_v*.zip"):
            _, v, _ = parse_model_name(p.stem)
            if v is not None:
                existing_versions.append(v)

        next_v = max(existing_versions) + 1 if existing_versions else 0
        return f"{base_name}_v{next_v}"

    # 3: Parent has version
    parent_json = Path(args.agent_model).with_suffix(".json")
    if parent_json.exists():
        try:
            with open(parent_json, "r") as f:
                parent_provenance = json.load(f)

            current_hparams = get_functional_args(args)

            is_same = True
            for k, v in current_hparams.items():
                if _provenance_arg(parent_provenance, k) != v:
                    is_same = False
                    break

            if is_same:
                return Path(args.agent_model).stem
        except Exception as e:
            print(f"Warning: Could not read parent provenance: {e}")

    # Args differ or no provenance: increment subversion
    current_subversions = []
    pattern = f"{base_name}_v{version}"
    for p in models_dir.glob(f"{pattern}*.zip"):
        _, v, s = parse_model_name(p.stem)
        if v == version:
            # Check if any of THESE match our current args first
            json_p = p.with_suffix(".json")
            if json_p.exists():
                try:
                    with open(json_p, "r") as f:
                        prov = json.load(f)
                    is_match = True
                    for k, v_curr in get_functional_args(args).items():
                        if _provenance_arg(prov, k) != v_curr:
                            is_match = False
                            break
                    if is_match:
                        return p.stem
                except:
                    pass
            current_subversions.append(s)

    if not current_subversions or (len(current_subversions) == 1 and current_subversions[0] == ''):
        return f"{base_name}_v{version}a"

    subs = sorted([s for s in current_subversions if s])
    last_s = subs[-1] if subs else ''
    return f"{base_name}_v{version}{increment_subversion(last_s)}"


class _LadderResult(NamedTuple):
    wins: int
    draws: int
    losses: int
    win_rate: float
    outcome_score: float
    mean_margin: float
    p1_margin: float
    p2_margin: float

    @property
    def rank(self) -> tuple[float, float]:
        return self.outcome_score, self.mean_margin


def _summarize_ladder_margins(margins: dict[int, list[float]]) -> _LadderResult:
    if not margins[1] or not margins[2]:
        raise ValueError("ladder results must include both player slots")

    p1_margin = sum(margins[1]) / len(margins[1])
    p2_margin = sum(margins[2]) / len(margins[2])
    mean_margin = (p1_margin + p2_margin) / 2.0
    all_margins = margins[1] + margins[2]
    wins = sum(margin > 0 for margin in all_margins)
    draws = sum(margin == 0 for margin in all_margins)
    losses = len(all_margins) - wins - draws
    win_rate = wins / len(all_margins)
    outcome_score = (wins + 0.5 * draws) / len(all_margins)
    return _LadderResult(
        wins=wins,
        draws=draws,
        losses=losses,
        win_rate=win_rate,
        outcome_score=outcome_score,
        mean_margin=mean_margin,
        p1_margin=p1_margin,
        p2_margin=p2_margin,
    )


def _terminal_agent_margin(info: dict, agent_slot: int) -> float:
    if agent_slot not in (1, 2):
        raise ValueError(f"invalid agent slot: {agent_slot}")
    board_margin = float(info["board"].score())
    return board_margin if agent_slot == 1 else -board_margin


class LadderEvalCallback(BaseCallback):
    """Every `freq` steps, play `n_rounds` vs ParameterizableBot(depth=bot_depth) and log the
    result. When `best_model_save_path` is set, this callback owns best-model selection: it
    saves `best_model.zip` whenever the outcome-first ladder rank reaches a new high.

    The rank is `(win + 0.5 * draw rate, balanced mean point margin)`, compared
    lexicographically. Outcome quality therefore cannot regress in exchange for a smaller
    losing margin, while margin still distinguishes checkpoints after the outcome score
    saturates. Evaluation plays exactly half its games in each player slot against a
    deterministic bot that optimizes the same point-margin objective.

    Note: lower `bot_depth` = stronger opponent (minmax triggers when abs(next tile) >=
    bot_depth, and tiles only go to 10), so depth 6 solves from ~10 empty cells while depth 8
    only solves the last 6.
    """

    def __init__(self, env_id: str, env_kwargs: dict, bot_depth: int = 6,
                 n_rounds: int = 30, freq: int = 50_000,
                 seed: Optional[int] = None,
                 best_model_save_path: Optional[str] = None):
        super().__init__()
        if n_rounds < 2 or n_rounds % 2 != 0:
            raise ValueError("n_rounds must be a positive even number")
        self.env_id = env_id
        self.env_kwargs = env_kwargs
        self.bot_depth = bot_depth
        self.n_rounds = n_rounds
        self.freq = freq
        # Evaluation must stay fixed even when training intentionally uses no seed.
        self.seed = 0 if seed is None else seed
        self.best_model_save_path = best_model_save_path
        self.best_rank = (-float("inf"), -float("inf"))
        self.best_timestep: Optional[int] = None
        self.best_model_saved = False
        self._last_eval = 0
        if self.best_model_save_path is not None:
            os.makedirs(self.best_model_save_path, exist_ok=True)

    @property
    def saved_model_path(self) -> Optional[str]:
        if self.best_model_save_path is None:
            return None
        return os.path.join(self.best_model_save_path, "best_model.zip")

    def _on_step(self) -> bool:
        if self.num_timesteps - self._last_eval >= self.freq:
            self._last_eval = self.num_timesteps
            self._run_eval()
        return True

    def _run_eval(self):
        from black_hole_env.wrappers import PlaneOpponentWrapper, get_plane_opponent_action
        from black_hole.bots import ParameterizableBot

        # Full-score minimax preserves optimal W/D/L play and resolves equal outcomes by
        # point margin. Disabling shuffle makes repeated checkpoint evaluations comparable.
        bot = ParameterizableBot(starting_depth=self.bot_depth, scorer=None, shuffle=False)
        opponents = [bot]
        margins = {1: [], 2: []}
        rounds_per_slot = self.n_rounds // 2

        for agent_slot in (1, 2):
            env = gym.make(self.env_id, **self.env_kwargs)
            env = OpponentPoolManager(env, opponents)
            env = PlaneOpponentWrapper(
                env,
                make_opponent_callback(opponents, get_plane_opponent_action),
                forced_player=agent_slot,
            )
            obs, _ = env.reset(seed=self.seed)
            try:
                while len(margins[agent_slot]) < rounds_per_slot:
                    action_masks = env.action_masks()
                    action, _ = self.model.predict(
                        obs, action_masks=action_masks, deterministic=True)
                    obs, _, terminated, truncated, info = env.step(action)
                    if terminated or truncated:
                        if "error" in info:
                            raise RuntimeError(f"Illegal action during ladder eval: {info['error']}")
                        # Read the terminal board instead of summing rewards. This remains the
                        # actual point margin with sparse scoring, jiggle starts, and reset-time
                        # opponent moves.
                        margins[agent_slot].append(
                            _terminal_agent_margin(info, agent_slot))
                        if len(margins[agent_slot]) < rounds_per_slot:
                            obs, _ = env.reset()
            finally:
                env.close()

        result = _summarize_ladder_margins(margins)
        self.logger.record(f"eval/ladder_win_rate_depth{self.bot_depth}", result.win_rate)
        self.logger.record(f"eval/ladder_score_depth{self.bot_depth}", result.outcome_score)
        self.logger.record(f"eval/ladder_margin_depth{self.bot_depth}", result.mean_margin)
        self.logger.record(f"eval/ladder_margin_p1_depth{self.bot_depth}", result.p1_margin)
        self.logger.record(f"eval/ladder_margin_p2_depth{self.bot_depth}", result.p2_margin)
        print(f"Ladder eval (depth {self.bot_depth}, {self.n_rounds} rounds): "
              f"{result.wins}W/{result.draws}D/{result.losses}L  "
              f"score={result.outcome_score:.3f}  margin={result.mean_margin:+.2f} "
              f"(P1 {result.p1_margin:+.2f} / P2 {result.p2_margin:+.2f})")

        if self.best_model_save_path is not None and result.rank > self.best_rank:
            self.best_rank = result.rank
            self.best_timestep = self.num_timesteps
            save_path = os.path.join(self.best_model_save_path, "best_model")
            self.model.save(save_path)
            self.best_model_saved = True
            print(f"  New best ladder rank "
                  f"({result.outcome_score:.3f}, {result.mean_margin:+.2f}) "
                  f"-> saved {save_path}.zip")


class SelfPlaySnapshotCallback(BaseCallback):
    """Every `freq` steps, snapshot the current policy and add it to the opponent pool."""

    def __init__(self, pool: list, freq: int = 100_000, max_snapshots: int = 5):
        super().__init__()
        self.pool = pool
        self.freq = freq
        self.max_snapshots = max_snapshots
        self._snapshots: list = []

    def _on_step(self) -> bool:
        if self.num_timesteps > 0 and self.num_timesteps % self.freq == 0:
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


def _file_sha256(path: Path) -> Optional[str]:
    if not path.is_file():
        return None
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _run_git(*args: str) -> Optional[str]:
    try:
        result = subprocess.run(
            ["git", *args],
            cwd=Path.cwd(),
            check=True,
            capture_output=True,
            text=True,
            timeout=5,
        )
        return result.stdout.rstrip("\n")
    except (OSError, subprocess.SubprocessError):
        return None


def capture_source_state() -> dict:
    """Capture the repository revision and identify any unreproducible local changes."""
    status = _run_git("status", "--porcelain=v1", "--untracked-files=all", "--", ".")
    diff = _run_git("diff", "--binary", "HEAD", "--", ".")
    return {
        "git_commit": _run_git("rev-parse", "HEAD"),
        "git_branch": _run_git("branch", "--show-current"),
        "git_repository": _run_git("rev-parse", "--show-toplevel"),
        "git_dirty": bool(status) if status is not None else None,
        "git_status": status.splitlines() if status else [],
        "git_diff_sha256": hashlib.sha256(diff.encode()).hexdigest() if diff is not None else None,
        "files": {
            name: _file_sha256(Path(name))
            for name in ("pyproject.toml", "uv.lock")
        },
    }


def capture_runtime() -> dict:
    """Capture versions of the direct project dependencies."""
    dependency_names = []
    pyproject_path = Path("pyproject.toml")
    if pyproject_path.is_file():
        with pyproject_path.open("rb") as source:
            dependencies = tomllib.load(source).get("project", {}).get("dependencies", [])
        dependency_names = [
            re.split(r"[<>=!~;\[]", spec, maxsplit=1)[0]
            for spec in dependencies
        ]

    versions = {}
    for name in dependency_names:
        try:
            versions[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            versions[name] = None

    return {
        "python": sys.version,
        "platform": platform.platform(),
        "dependencies": versions,
    }


def capture_invocation(argv: Optional[list[str]] = None) -> dict:
    """Capture parsed process arguments and a canonical replayable command."""
    process_argv = list(sys.argv if argv is None else argv)
    executable_argv = [sys.executable, *process_argv]
    return {
        "argv": process_argv,
        "python_original_argv": list(getattr(sys, "orig_argv", executable_argv)),
        "executable": sys.executable,
        "script": str(Path(process_argv[0]).resolve()) if process_argv else None,
        "working_directory": str(Path.cwd()),
        "canonical_command": shlex.join(executable_argv),
        "recommended_replay_command": shlex.join(["uv", "run", *process_argv]),
    }


def save_pending_invocation(
    args: Namespace,
    argv: Optional[list[str]] = None,
    out_path: Optional[Path] = None,
) -> Path:
    """Atomically record a training command before long-running work begins."""
    path = Path(out_path) if out_path is not None else PENDING_RUN_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = {
        "schema_version": 1,
        "status": "pending",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "arguments": vars(args).copy(),
        "invocation": capture_invocation(argv),
    }
    temporary_path = path.with_suffix(path.suffix + ".tmp")
    with temporary_path.open("w") as destination:
        json.dump(pending, destination, indent=2)
        destination.write("\n")
    os.replace(temporary_path, path)
    print(f"Pending invocation saved to {path}")
    return path


def clear_pending_invocation(path: Optional[Path] = None) -> None:
    """Remove the write-ahead invocation after train2 exits successfully."""
    pending_path = Path(path) if path is not None else PENDING_RUN_PATH
    pending_path.unlink(missing_ok=True)


def save_provenance(
    model_name: str,
    args: Namespace,
    env_id: str,
    policy: str,
    steps_trained: int,
    mean_reward: float,
    std_reward: float,
    effective_opponents: Optional[dict] = None,
    training_configuration: Optional[dict] = None,
    argv: Optional[list[str]] = None,
) -> dict:
    """Write a sidecar JSON file to models/ recording how a model was produced.

    Returns the provenance dict so callers can reuse it (e.g. as W&B artifact metadata).
    """
    models_dir = Path("models")
    models_dir.mkdir(exist_ok=True)
    provenance = {
        "schema_version": PROVENANCE_SCHEMA_VERSION,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "model_name": model_name,
        "env_id": env_id,
        "policy": policy,
        "steps_trained": steps_trained,
        "parent_model": args.agent_model,
        "opponent_models": args.opponent_models,
        "heuristic_models": args.heuristic_models,
        "eval": {
            "mean_reward": mean_reward,
            "std_reward": std_reward,
        },
        "arguments": vars(args).copy(),
        "hyperparameters": get_functional_args(args),
        "effective_opponents": effective_opponents,
        "training_configuration": training_configuration,
        "invocation": capture_invocation(argv),
        "source": capture_source_state(),
        "runtime": capture_runtime(),
    }
    out_path = models_dir / f"{model_name}.json"
    with open(out_path, "wt") as f:
        json.dump(provenance, f, indent=2)
    print(f"Provenance saved to {out_path}")
    return provenance


def setup_video_output(process_start: datetime, args) -> str:
    """Create video output directory and write the run arguments, return the path."""
    now_str = process_start.isoformat().replace(":", "-")
    video_path = f'./video/{now_str}/'
    os.makedirs(video_path)
    with open(os.path.join(video_path, "arguments.txt"), 'wt') as f:
        f.write(str(args))
    return video_path


def run_inference_loop(env, model, args) -> None:
    """Run 1000 inference episodes and print cumulative win/loss stats per player slot."""
    obs, info = env.reset()
    current_agent_slot = info['agent_slot']
    print(f"Agent is player {current_agent_slot}")
    total_reward = 0

    stats = {
        1: {"wins": 0, "losses": 0, "draws": 0},
        2: {"wins": 0, "losses": 0, "draws": 0},
    }
    episodes = 0

    for _ in range(1000):
        action_masks = env.action_masks()

        obs_tensor, _ = model.policy.obs_to_tensor(obs)
        with torch.no_grad():
            distribution = model.policy.get_distribution(obs_tensor)
            mask_tensor = torch.as_tensor(action_masks, dtype=torch.bool, device=model.device).reshape(1, -1)
            distribution.apply_masking(mask_tensor)
            env.unwrapped.q_values = distribution.distribution.probs.cpu().numpy()[0]

        action, _states = model.predict(obs, action_masks=action_masks, deterministic=True)
        obs, reward, terminated, truncated, info = env.step(action)
        total_reward += reward

        if terminated or truncated:
            episodes += 1

            if total_reward > 0:
                stats[current_agent_slot]["wins"] += 1
                outcome = "Win"
            elif total_reward < 0:
                stats[current_agent_slot]["losses"] += 1
                outcome = "Loss"
            else:
                stats[current_agent_slot]["draws"] += 1
                outcome = "Draw"

            print(f"\n--- Episode {episodes} Finished ---")
            print(f"Agent played as Player {current_agent_slot} | Outcome: {outcome} (Reward: {total_reward})")

            print("Cumulative Stats:")
            for slot in [1, 2]:
                s = stats[slot]
                total_games = sum(s.values())
                if total_games > 0:
                    win_rate = (s['wins'] / total_games) * 100
                    print(f"  As Player {slot}: {s['wins']}W / {s['losses']}L / {s['draws']}D ({win_rate:.1f}% Win Rate)")
            print("---------------------------\n")

            total_reward = 0
            obs, info = env.reset()
            current_agent_slot = info['agent_slot']

    env.close()


def print_behaviors(stats_env) -> None:
    """Print a table of behavioral statistics from RecordCustomStatisticsWrapper."""
    subtotals: list[Counter] = [Counter() for _ in range(len(stats_env.keys))]
    max_width: list[int] = [len(key) for key in stats_env.keys] + [10, 6]
    log = stats_env.log
    total = log.total()
    for row_keys, row_count in log.items():
        for i, k in enumerate(row_keys):
            subtotals[i][k] += row_count
    for i, counter in enumerate(subtotals):
        for k in counter.keys():
            max_width[i] = max(max_width[i], len(str(k)))

    def print_row(cells):
        print('|', end='')
        for i, cell in enumerate(cells):
            if isinstance(cell, float):
                cell = "{:.4f}".format(cell)
            else:
                cell = str(cell)
            left_padding = (max_width[i] + 1 - len(cell))
            print(' ' * left_padding, end='')
            print(cell, end='')
            print(' |', end='')
        print()

    def print_separator():
        print('|', end='')
        for i in range(len(max_width)):
            print('-' * (max_width[i] + 2), end='')
            print('|', end='')
        print()

    print_row(stats_env.keys + ["Count", "Ratio"])
    print_separator()

    sorted_rows = sorted(log.keys())
    for row_keys in sorted_rows:
        count = log[row_keys]
        print_row(list(row_keys) + [count, count / log.total()])
    for subtotal_idx, subtotal_counter in enumerate(subtotals):
        print_separator()
        sorted_rows = sorted(subtotal_counter.keys())
        for subtotal_key in sorted_rows:
            subtotal_count = subtotal_counter[subtotal_key]
            row = ['*'] * subtotal_idx + [subtotal_key] + ['*'] * (len(stats_env.keys) - 1 - subtotal_idx) + [
                subtotal_count, subtotal_count / log.total()]
            print_row(row)
    print_separator()
    print_row(["Total"] + (['-'] * (len(stats_env.keys) - 1)) + [total, 1.0])
