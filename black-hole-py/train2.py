import argparse
from datetime import datetime

import black_hole_env  # noqa: F401  (imported for side effect: registers the environment)
import gymnasium as gym
from black_hole_env.wrappers import PlaneOpponentWrapper, get_plane_opponent_action, PlaneAugmentationWrapper
from gymnasium.wrappers import RecordEpisodeStatistics, RecordVideo
from sb3_contrib import MaskablePPO
from sb3_contrib.common.maskable.callbacks import MaskableEvalCallback
from sb3_contrib.common.maskable.evaluation import evaluate_policy
from stable_baselines3.common.callbacks import CallbackList
from stable_baselines3.common.monitor import Monitor
from stable_baselines3.common.vec_env import SubprocVecEnv

from black_hole.cnn import BlackHoleCNN
from black_hole.training import (
    OpponentPoolManager, load_opponents, make_opponent_callback,
    add_common_train_args, setup_video_output, run_inference_loop, save_provenance,
    resolve_model_name, SelfPlaySnapshotCallback, LadderEvalCallback,
)

N_ENVS = 8


def build_env_fn(all_opponents, args):
    """Return a factory that creates one fully-wrapped training env (for SubprocVecEnv)."""
    def env_fn():
        env = gym.make("black_hole_env/BlackHolePlaneEnv-v1",
                       jiggle_steps=args.jiggle_steps,
                       sparse_scoring=args.sparse_scoring)
        if all_opponents:
            env = OpponentPoolManager(env, all_opponents)
        env = PlaneOpponentWrapper(
            env,
            make_opponent_callback(all_opponents, get_plane_opponent_action),
            forced_player=args.forced_player,
        )
        if args.augment:
            env = PlaneAugmentationWrapper(env)
        env = RecordEpisodeStatistics(env)
        return env
    return env_fn


def main():
    process_start = datetime.now()

    parser = argparse.ArgumentParser(description="Train Black Hole agent (CNN policy, plane env).")
    add_common_train_args(parser)
    parser.add_argument("--no-augment", dest="augment", action="store_false",
                        help="Disable triangle-symmetry augmentation of training envs.")
    args = parser.parse_args()

    model_name = resolve_model_name(args, "maskable_ppo_2_black_hole_model")
    print(f"Model will be saved as: {model_name}")

    all_opponents = load_opponents(args.opponent_models, args.heuristic_models,
                                   expected_obs_shape=(26, 6, 6))

    # 3.1: Default to heuristic pool when no opponents given and --random-opponent not set.
    if not all_opponents and not args.random_opponent:
        all_opponents = load_opponents(
            [],
            ["SmartEdgeHuggerBot", "EvenSmarterEdgeHuggerBot", "FairAndBalancedEdgeHuggerBot"],
        )

    env = SubprocVecEnv([build_env_fn(all_opponents, args)] * N_ENVS)

    policy_kwargs = dict(
        features_extractor_class=BlackHoleCNN,
        features_extractor_kwargs=dict(features_dim=256),
        net_arch=dict(pi=[64], vf=[64]),
    )

    if args.agent_model:
        print(f"Loading agent model from {args.agent_model} as a starting point...")
        model = MaskablePPO.load(args.agent_model, env=env,
                                 tensorboard_log="./logs/tensorboard/")
    else:
        model = MaskablePPO("CnnPolicy", env,
                            policy_kwargs=policy_kwargs,
                            learning_rate=3e-4,
                            ent_coef=args.ent_coef,
                            gamma=args.gamma,
                            batch_size=64,
                            n_steps=2048,
                            tensorboard_log="./logs/tensorboard/")

    if not args.skip_training:
        # Eval uses a fixed copy of the initial opponent pool so it stays stationary.
        eval_opponents = list(all_opponents)
        eval_env = gym.make("black_hole_env/BlackHolePlaneEnv-v1",
                            jiggle_steps=args.jiggle_steps,
                            sparse_scoring=args.sparse_scoring)
        if eval_opponents:
            eval_env = OpponentPoolManager(eval_env, eval_opponents)
        eval_env = PlaneOpponentWrapper(
            eval_env,
            make_opponent_callback(eval_opponents, get_plane_opponent_action),
            forced_player=args.forced_player,
        )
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

        # 3.2: Self-play snapshots update all_opponents (training pool in main process).
        selfplay_callback = SelfPlaySnapshotCallback(pool=all_opponents, freq=100_000, max_snapshots=5)
        # 4: Periodic ladder eval against depth-8 bot, logged to TensorBoard.
        ladder_callback = LadderEvalCallback(
            env_id="black_hole_env/BlackHolePlaneEnv-v1",
            env_kwargs={"jiggle_steps": args.jiggle_steps, "sparse_scoring": args.sparse_scoring},
            bot_depth=8, n_rounds=10, freq=250_000,
        )
        callbacks = CallbackList([eval_callback, selfplay_callback, ladder_callback])

        model.learn(args.total_timesteps, callback=callbacks)
        model.save(f"models/{model_name}")
        print(f"Model saved successfully to models/{model_name}.zip")

        mean_reward, std_reward = evaluate_policy(model, eval_env, n_eval_episodes=30)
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

    inf_env = gym.make("black_hole_env/BlackHolePlaneEnv-v1",
                       render_mode="rgb_array",
                       jiggle_steps=args.jiggle_steps,
                       sparse_scoring=args.sparse_scoring)
    inf_env = RecordVideo(inf_env, video_path, episode_trigger=lambda x: True, fps=4)
    if all_opponents:
        inf_env = OpponentPoolManager(inf_env, all_opponents)
    inf_env = PlaneOpponentWrapper(
        inf_env,
        make_opponent_callback(all_opponents, get_plane_opponent_action),
        forced_player=args.forced_player,
    )

    run_inference_loop(inf_env, model, args)


if __name__ == '__main__':
    main()
