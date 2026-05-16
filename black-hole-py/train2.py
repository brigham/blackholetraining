import argparse
import os
import random
from argparse import BooleanOptionalAction
from collections import Counter
from datetime import datetime

import black_hole_env  # noqa: F401  (imported for side effect: registers the environment)
import gymnasium as gym
import torch
from black_hole_env.wrappers import PlaneOpponentWrapper, get_plane_opponent_action, AugmentationWrapper, \
    RecordCustomStatisticsWrapper
from gymnasium.wrappers import RecordEpisodeStatistics, RecordVideo
from sb3_contrib import MaskablePPO
from sb3_contrib.common.maskable.callbacks import MaskableEvalCallback
from sb3_contrib.common.maskable.evaluation import evaluate_policy
from stable_baselines3.common.monitor import Monitor

import bots
from black_hole_train.black_hole_cnn import BlackHoleCNN

OpponentWrapper = PlaneOpponentWrapper
get_opponent_action = get_plane_opponent_action


class OpponentPoolManager(gym.Wrapper):
    """
    Wrapper to randomly select an opponent model from a pool at the start of each episode.
    This helps prevent catastrophic forgetting by training against various historical models.
    """

    def __init__(self, env, opponent_models):
        super().__init__(env)
        self.opponent_models = opponent_models

    def reset(self, **kwargs):
        if self.opponent_models:
            self.env.unwrapped.active_opponent = random.choice(self.opponent_models)
        return self.env.reset(**kwargs)


def main():
    process_start = datetime.now()

    parser = argparse.ArgumentParser(description="Train Black Hole agent.")
    parser.add_argument("--opponent-models", type=str, nargs='+', default=[],
                        help="Path(s) to saved MaskablePPO model(s) to use as opponents.")
    parser.add_argument("--agent-model", type=str, default=None,
                        help="Path to a saved MaskablePPO model to use as the starting point for training.")
    parser.add_argument("--skip-training", action="store_true",
                        help="Skip training and jump straight to inference.")
    parser.add_argument("--jiggle-steps", type=int, default=0,
                        help="How many random steps to play before training.")
    parser.add_argument("--ent_coef", type=float, default=0.01,
                        help="Entropy coefficient for PPO")
    parser.add_argument("--gamma", type=float, default=0.99,
                        help="Discount factor for PPO")
    parser.add_argument("--heuristic-models", type=str, nargs='+', default=[],
                        help="Class name of heuristic bot to use as opponent.")
    parser.add_argument("--forced-player", type=int, default=None, choices=[None, 1, 2],
                        help="If set, which player the agent will play as.")
    parser.add_argument("--sparse-scoring", action=BooleanOptionalAction, default=False,
                        help="Whether to delay reward till end condition.")
    args = parser.parse_args()

    opponent_models = []
    if args.opponent_models:
        for path in args.opponent_models:
            print(f"Loading opponent model from {path}...")
            opponent_models.append(MaskablePPO.load(path))

    heuristic_models = []
    if args.heuristic_models:
        for name in args.heuristic_models:
            bot_class = getattr(bots, name)
            heuristic_models.append(bot_class())

    all_opponents = opponent_models + heuristic_models

    def get_opponent_callback():
        if not all_opponents:
            return get_opponent_action

        # Accommodates whatever signature the wrapper uses, as long as `obs` is first
        def model_action_fn(obs, env, board=None, *args_cb, **kwargs_cb):
            # Retrieve the model randomly assigned for this specific episode
            active_model = getattr(env.unwrapped, 'active_opponent', all_opponents[0])

            if hasattr(active_model, 'get_opponent_action'):
                return active_model.get_opponent_action(obs, env, board)
            else:
                action_masks = env.unwrapped.action_masks()
                action, _ = active_model.predict(obs, action_masks=action_masks, deterministic=True)
                return action

        return model_action_fn

    # 1. Instantiate the environment
    env = gym.make("black_hole_env/BlackHolePlaneEnv-v0", jiggle_steps=args.jiggle_steps,
                   sparse_scoring=args.sparse_scoring)
    if all_opponents:
        env = OpponentPoolManager(env, all_opponents)
    # 2. Apply your wrapper
    env = OpponentWrapper(env, get_opponent_callback(), forced_player=2)  # args.forced_player)
    # Apply the Monitor wrapper to record episode statistics for logging
    env = RecordEpisodeStatistics(env)
    # Apply the action masker wrapper
    # env = ActionMasker(env, mask_fn)
    # Apply the augmentation wrapper to train in different orientations.
    # env = AugmentationWrapper(env)

    # Track some behavior.
    # env = RecordCustomStatisticsWrapper(env, ["agent_slot", "augmentation.transform"], include_outcome=True)
    # stats_env = env

    # Define a custom neural network architecture
    # Here we use 2 hidden layers with 128 neurons each
    policy_kwargs = dict(
        features_extractor_class=BlackHoleCNN,
        features_extractor_kwargs=dict(features_dim=256),
        # net_arch defines optional extra fully connected layers
        # AFTER the CNN trunk for the policy (pi) and value (vf) heads
        net_arch=dict(pi=[64], vf=[64])
    )

    # For sparse rewards (only at the end of the game), we increase exploration 
    # by adding an entropy coefficient (ent_coef) and ensure gamma is high enough 
    # so the final reward propagates back to early actions.
    if args.agent_model:
        print(f"Loading agent model from {args.agent_model} as a starting point...")
        model = MaskablePPO.load(args.agent_model, env=env)
    else:
        model = MaskablePPO("CnnPolicy", env,
                            policy_kwargs=policy_kwargs,
                            # ent_coef=args.ent_coef,
                            # gamma=args.gamma,
                            learning_rate=3e-4,
                            batch_size=64,
                            n_steps=2048 # Number of steps to run per environment per update
        )

    if not args.skip_training:
        # Create a separate environment for evaluation
        eval_env = gym.make("black_hole_env/BlackHolePlaneEnv-v0", jiggle_steps=args.jiggle_steps,
                            sparse_scoring=args.sparse_scoring)
        if all_opponents:
            eval_env = OpponentPoolManager(eval_env, all_opponents)
        eval_env = OpponentWrapper(eval_env, get_opponent_callback(), forced_player=args.forced_player)
        eval_env = Monitor(eval_env)
        # eval_env = ActionMasker(eval_env, mask_fn)
        # eval_env = AugmentationWrapper(eval_env)

        # Set up the evaluation callback
        # Evaluate every 2,000 steps, running 10 test episodes each time
        eval_callback = MaskableEvalCallback(
            eval_env,
            best_model_save_path="./logs/best_model2/",
            log_path="./logs/results2/",
            eval_freq=20_000,
            n_eval_episodes=30,  # Increased to stabilize variance from random starting turns
            deterministic=True,
            render=False
        )

        model.learn(200_000, callback=eval_callback)

        # 3. Save the trained model to disk
        model.save("maskable_ppo_2_black_hole_model")
        print("Model saved successfully!")

        # 4. Evaluate the policy
        mean_reward, std_reward = evaluate_policy(model, env, n_eval_episodes=30)
        print(f"Mean reward: {mean_reward:.2f} +/- {std_reward:.2f}")

        # 5. Show breakdown of behavior of various wrappers.
        # print_behaviors(stats_env)

    # 6. Run inference to watch the model play
    print("Starting inference loop...")
    # Close the training environment and open a new one with rendering enabled
    env.close()

    now_str = process_start.isoformat().replace(":", "-")
    video_path = f'./video/{now_str}/'
    os.makedirs(video_path)
    with open(os.path.join(video_path, "arguments.txt"), 'wt') as args_fp:
        args_fp.write(str(args))

    env = gym.make("black_hole_env/BlackHolePlaneEnv-v0",
                   render_mode="rgb_array",
                   jiggle_steps=args.jiggle_steps,
                   sparse_scoring=args.sparse_scoring)
    env = RecordVideo(env, video_path, episode_trigger=lambda x: True, fps=4)
    if all_opponents:
        env = OpponentPoolManager(env, all_opponents)
    env = OpponentWrapper(env, get_opponent_callback(), forced_player=args.forced_player)
    # env = ActionMasker(env, mask_fn)
    # env = AugmentationWrapper(env)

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

        # Retrieve the mask for inference to prevent picking invalid actions
        action_masks = env.action_masks()

        # PPO uses an Actor-Critic architecture rather than Q-values. 
        # We can extract the action probabilities from the policy to power the heatmap.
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
                    print(
                        f"  As Player {slot}: {s['wins']}W / {s['losses']}L / {s['draws']}D ({win_rate:.1f}% Win Rate)")
            print("---------------------------\n")

            total_reward = 0
            obs, info = env.reset()
            current_agent_slot = info['agent_slot']

    env.close()


def print_behaviors(stats_env):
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
            row = ['*'] * (subtotal_idx) + [subtotal_key] + ['*'] * (len(stats_env.keys) - 1 - subtotal_idx) + [
                subtotal_count, subtotal_count / log.total()]
            print_row(row)
    print_separator()
    print_row(["Total"] + (['-'] * (len(stats_env.keys) - 1)) + [total, 1.0])


if __name__ == '__main__':
    main()
