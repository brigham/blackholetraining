import argparse
from datetime import datetime

import black_hole_env  # noqa: F401  (imported for side effect: registers the environment)
import gymnasium as gym
from black_hole_env.wrappers import PlaneOpponentWrapper, get_plane_opponent_action
from gymnasium.wrappers import RecordEpisodeStatistics, RecordVideo
from sb3_contrib import MaskablePPO
from sb3_contrib.common.maskable.callbacks import MaskableEvalCallback
from sb3_contrib.common.maskable.evaluation import evaluate_policy
from stable_baselines3.common.monitor import Monitor

from black_hole.cnn import BlackHoleCNN
from black_hole.training import (
    OpponentPoolManager, load_opponents, make_opponent_callback,
    add_common_train_args, setup_video_output, run_inference_loop, save_provenance,
    resolve_model_name,
)


def main():
    process_start = datetime.now()

    parser = argparse.ArgumentParser(description="Train Black Hole agent (CNN policy, plane env).")
    add_common_train_args(parser)
    args = parser.parse_args()

    model_name = resolve_model_name(args, "maskable_ppo_2_black_hole_model")
    print(f"Model will be saved as: {model_name}")

    all_opponents = load_opponents(args.opponent_models, args.heuristic_models,
                                   expected_obs_shape=(26, 6, 6))

    def get_opponent_callback():
        return make_opponent_callback(all_opponents, get_plane_opponent_action)

    env = gym.make("black_hole_env/BlackHolePlaneEnv-v1", jiggle_steps=args.jiggle_steps,
                   sparse_scoring=args.sparse_scoring)
    if all_opponents:
        env = OpponentPoolManager(env, all_opponents)
    env = PlaneOpponentWrapper(env, get_opponent_callback(), forced_player=args.forced_player)
    env = RecordEpisodeStatistics(env)

    policy_kwargs = dict(
        features_extractor_class=BlackHoleCNN,
        features_extractor_kwargs=dict(features_dim=256),
        net_arch=dict(pi=[64], vf=[64]),
    )

    if args.agent_model:
        print(f"Loading agent model from {args.agent_model} as a starting point...")
        model = MaskablePPO.load(args.agent_model, env=env)
    else:
        model = MaskablePPO("CnnPolicy", env,
                            policy_kwargs=policy_kwargs,
                            learning_rate=3e-4,
                            ent_coef=args.ent_coef,
                            gamma=args.gamma,
                            batch_size=64,
                            n_steps=2048)

    if not args.skip_training:
        eval_env = gym.make("black_hole_env/BlackHolePlaneEnv-v1", jiggle_steps=args.jiggle_steps,
                            sparse_scoring=args.sparse_scoring)
        if all_opponents:
            eval_env = OpponentPoolManager(eval_env, all_opponents)
        eval_env = PlaneOpponentWrapper(eval_env, get_opponent_callback(), forced_player=args.forced_player)
        eval_env = Monitor(eval_env)

        eval_callback = MaskableEvalCallback(
            eval_env,
            best_model_save_path="./logs/best_model2/",
            log_path="./logs/results2/",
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
            env_id="black_hole_env/BlackHolePlaneEnv-v1",
            policy="CnnPolicy",
            steps_trained=args.total_timesteps,
            mean_reward=mean_reward,
            std_reward=std_reward,
        )

    print("Starting inference loop...")
    video_path = setup_video_output(process_start, args)

    env = gym.make("black_hole_env/BlackHolePlaneEnv-v1",
                   render_mode="rgb_array",
                   jiggle_steps=args.jiggle_steps,
                   sparse_scoring=args.sparse_scoring)
    env = RecordVideo(env, video_path, episode_trigger=lambda x: True, fps=4)
    if all_opponents:
        env = OpponentPoolManager(env, all_opponents)
    env = PlaneOpponentWrapper(env, get_opponent_callback(), forced_player=args.forced_player)

    run_inference_loop(env, model, args)


if __name__ == '__main__':
    main()
