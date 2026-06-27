import argparse
from datetime import datetime

import black_hole_env  # noqa: F401  (imported for side effect: registers the environment)
import gymnasium as gym
from black_hole_env.wrappers import OpponentWrapper, get_opponent_action, AugmentationWrapper, \
    RecordCustomStatisticsWrapper
from gymnasium.wrappers import RecordEpisodeStatistics, RecordVideo
from sb3_contrib import MaskablePPO
from sb3_contrib.common.maskable.callbacks import MaskableEvalCallback
from sb3_contrib.common.maskable.evaluation import evaluate_policy
from stable_baselines3.common.monitor import Monitor

from black_hole.training import (
    OpponentPoolManager, load_opponents, make_opponent_callback,
    add_common_train_args, setup_video_output, run_inference_loop, print_behaviors,
    save_provenance, resolve_model_name, get_effective_opponent_configuration,
)


def main():
    process_start = datetime.now()

    parser = argparse.ArgumentParser(description="Train Black Hole agent (MLP policy).")
    add_common_train_args(parser)
    args = parser.parse_args()

    model_name = resolve_model_name(args, "maskable_ppo_black_hole_model")
    print(f"Model will be saved as: {model_name}")

    effective_opponents = get_effective_opponent_configuration(args)
    all_opponents = load_opponents(
        effective_opponents["model_paths"], effective_opponents["heuristic_specs"])

    def get_opponent_callback():
        return make_opponent_callback(all_opponents, get_opponent_action)

    env = gym.make("black_hole_env/BlackHoleEnv-v0", jiggle_steps=args.jiggle_steps, sparse_scoring=args.sparse_scoring)
    if all_opponents:
        env = OpponentPoolManager(env, all_opponents)
    env = OpponentWrapper(env, get_opponent_callback(), forced_player=args.forced_player)
    env = RecordEpisodeStatistics(env)
    env = AugmentationWrapper(env)
    env = RecordCustomStatisticsWrapper(env, ["agent_slot", "augmentation.transform"], include_outcome=True)
    stats_env = env

    policy_kwargs = dict(net_arch=[128, 128])

    if args.agent_model:
        print(f"Loading agent model from {args.agent_model} as a starting point...")
        model = MaskablePPO.load(args.agent_model, env=env, seed=args.seed)
    else:
        model = MaskablePPO("MlpPolicy", env,
                            policy_kwargs=policy_kwargs,
                            ent_coef=args.ent_coef,
                            gamma=args.gamma,
                            seed=args.seed)

    if not args.skip_training:
        eval_env = gym.make("black_hole_env/BlackHoleEnv-v0", jiggle_steps=args.jiggle_steps,
                            sparse_scoring=args.sparse_scoring)
        if all_opponents:
            eval_env = OpponentPoolManager(eval_env, all_opponents)
        eval_env = OpponentWrapper(eval_env, get_opponent_callback(), forced_player=args.forced_player)
        eval_env = Monitor(eval_env)
        eval_env = AugmentationWrapper(eval_env)
        eval_env.reset(seed=args.seed)

        eval_callback = MaskableEvalCallback(
            eval_env,
            best_model_save_path="./logs/best_model/",
            log_path="./logs/results/",
            eval_freq=20_000,
            n_eval_episodes=30,
            deterministic=True,
            render=False,
        )

        model.learn(args.total_timesteps, callback=eval_callback)
        model.save(f"models/{model_name}")
        print(f"Model saved successfully to models/{model_name}.zip")

        mean_reward, std_reward = evaluate_policy(model, env, n_eval_episodes=30)
        print(f"Mean reward: {mean_reward:.2f} +/- {std_reward:.2f}")

        save_provenance(
            model_name=model_name,
            args=args,
            env_id="black_hole_env/BlackHoleEnv-v0",
            policy="MlpPolicy",
            steps_trained=args.total_timesteps,
            mean_reward=mean_reward,
            std_reward=std_reward,
            effective_opponents=effective_opponents,
            training_configuration={
                "initialization": {
                    "mode": "continued" if args.agent_model else "new",
                    "parent_model": args.agent_model,
                },
                "n_envs": 1,
                "policy_kwargs": policy_kwargs,
                "eval": {"frequency": 20_000, "episodes": 30},
            },
        )

        print_behaviors(stats_env)

    print("Starting inference loop...")
    video_path = setup_video_output(process_start, args)

    env = gym.make("black_hole_env/BlackHoleEnv-v0",
                   render_mode="rgb_array",
                   jiggle_steps=args.jiggle_steps,
                   sparse_scoring=args.sparse_scoring)
    env = RecordVideo(env, video_path, episode_trigger=lambda x: True, fps=4)
    if all_opponents:
        env = OpponentPoolManager(env, all_opponents)
    env = OpponentWrapper(env, get_opponent_callback(), forced_player=args.forced_player)
    env = AugmentationWrapper(env)

    run_inference_loop(env, model, args)


if __name__ == '__main__':
    main()
