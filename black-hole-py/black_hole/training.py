import json
import os
import random
from argparse import BooleanOptionalAction, Namespace
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import gymnasium as gym
import torch
from sb3_contrib import MaskablePPO

from black_hole import bots


class OpponentPoolManager(gym.Wrapper):
    """Randomly selects an opponent from a pool at the start of each episode."""

    def __init__(self, env, opponent_models):
        super().__init__(env)
        self.opponent_models = opponent_models

    def reset(self, **kwargs):
        if self.opponent_models:
            self.env.unwrapped.active_opponent = random.choice(self.opponent_models)
        return self.env.reset(**kwargs)


def load_opponents(opponent_model_paths: list[str], heuristic_names: list[str]) -> list:
    """Return combined list of neural network + heuristic opponents."""
    opponents = []
    for path in opponent_model_paths:
        print(f"Loading opponent model from {path}...")
        opponents.append(MaskablePPO.load(path))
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
            return active_model.get_opponent_action(obs, env, board)
        action_masks = env.unwrapped.action_masks()
        action, _ = active_model.predict(obs, action_masks=action_masks, deterministic=True)
        return action

    return model_action_fn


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


def save_provenance(
    model_name: str,
    args: Namespace,
    env_id: str,
    policy: str,
    steps_trained: int,
    mean_reward: float,
    std_reward: float,
) -> None:
    """Write a sidecar JSON file to models/ recording how a model was produced."""
    models_dir = Path("models")
    models_dir.mkdir(exist_ok=True)
    provenance = {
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
        "hyperparameters": {
            "ent_coef": getattr(args, "ent_coef", None),
            "gamma": getattr(args, "gamma", None),
            "jiggle_steps": args.jiggle_steps,
            "sparse_scoring": args.sparse_scoring,
            "forced_player": args.forced_player,
        },
    }
    out_path = models_dir / f"{model_name}.json"
    with open(out_path, "wt") as f:
        json.dump(provenance, f, indent=2)
    print(f"Provenance saved to {out_path}")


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

        action, _states = model.predict(obs, action_masks=action_masks, deterministic=False)
        obs, reward, terminated, truncated, info = env.step(action)
        total_reward += reward

        if terminated or truncated:
            episodes += 1

            if not args.sparse_scoring:
                if total_reward > 0:
                    stats[current_agent_slot]["wins"] += 1
                    outcome = "Win"
                elif total_reward < 0:
                    stats[current_agent_slot]["losses"] += 1
                    outcome = "Loss"
                else:
                    stats[current_agent_slot]["draws"] += 1
                    outcome = "Draw"
            else:
                if total_reward > 0.5:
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
