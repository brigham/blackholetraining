import argparse
from datetime import datetime
from pathlib import Path

import wandb
from wandb.integration.sb3 import WandbCallback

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
    get_effective_opponent_configuration, save_pending_invocation,
    clear_pending_invocation,
)

N_ENVS = 8
DEFAULT_HEURISTIC_MODELS = (
    "SmartEdgeHuggerBot",
    "EvenSmarterEdgeHuggerBot",
    "FairAndBalancedEdgeHuggerBot",
)


def maybe_regret_shaping(env, args):
    """Wrap the base env in regret shaping when --regret-shaping is set, else no-op.

    Must be applied to the base single-move env before the opponent wrapper so
    both players' moves are rescored. Imported lazily so the book/solver is only
    touched when the flag is on.
    """
    if not getattr(args, "regret_shaping", False):
        return env
    from black_hole.regret_shaping import RegretShapingWrapper
    return RegretShapingWrapper(env, max_solve_empties=args.regret_max_empties)


def build_env_fn(all_opponents, args):
    """Return a factory that creates one fully-wrapped training env (for SubprocVecEnv)."""
    def env_fn():
        env = gym.make("black_hole_env/BlackHolePlaneEnv-v1",
                       jiggle_steps=args.jiggle_steps,
                       sparse_scoring=args.sparse_scoring)
        env = maybe_regret_shaping(env, args)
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
    parser.add_argument("--ladder-eval-depth", type=int, default=6,
                        help="ParameterizableBot starting_depth used for best-model selection "
                             "(lower = stronger; depth 6 solves from ~10 empty cells).")
    parser.add_argument("--ladder-eval-rounds", type=int, default=30,
                        help="Even number of rounds per ladder eval; split equally between P1/P2.")
    parser.add_argument("--ladder-eval-freq", type=int, default=50_000,
                        help="Env steps between ladder evals / best-model checks.")
    args = parser.parse_args()
    if args.ladder_eval_rounds < 2 or args.ladder_eval_rounds % 2 != 0:
        parser.error("--ladder-eval-rounds must be a positive even number")

    save_pending_invocation(args)

    model_name = resolve_model_name(args, "maskable_ppo_2_black_hole_model")
    print(f"Model will be saved as: {model_name}")

    # W&B run: tracks metrics (synced from SB3's TensorBoard), config, and model artifacts.
    run = wandb.init(
        project="black-hole",
        name=model_name,
        config=vars(args),
        sync_tensorboard=True,
        save_code=True,
    )

    effective_opponents = get_effective_opponent_configuration(
        args, DEFAULT_HEURISTIC_MODELS)
    all_opponents = load_opponents(
        effective_opponents["model_paths"],
        effective_opponents["heuristic_specs"],
        expected_obs_shape=(26, 6, 6),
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
                                 tensorboard_log="./logs/tensorboard/", seed=args.seed)
    else:
        model = MaskablePPO("CnnPolicy", env,
                            policy_kwargs=policy_kwargs,
                            learning_rate=3e-4,
                            ent_coef=args.ent_coef,
                            gamma=args.gamma,
                            batch_size=64,
                            n_steps=2048,
                            seed=args.seed,
                            tensorboard_log="./logs/tensorboard/")

    if not args.skip_training:
        # Eval uses a fixed copy of the initial opponent pool so it stays stationary.
        eval_opponents = list(all_opponents)
        eval_env = gym.make("black_hole_env/BlackHolePlaneEnv-v1",
                            jiggle_steps=args.jiggle_steps,
                            sparse_scoring=args.sparse_scoring)
        eval_env = maybe_regret_shaping(eval_env, args)
        if eval_opponents:
            eval_env = OpponentPoolManager(eval_env, eval_opponents)
        eval_env = PlaneOpponentWrapper(
            eval_env,
            make_opponent_callback(eval_opponents, get_plane_opponent_action),
            forced_player=args.forced_player,
        )
        eval_env = Monitor(eval_env)
        eval_env.reset(seed=args.seed)

        # Logs the reward curve vs the stationary heuristic pool, but no longer selects the
        # best model — that is owned by the ladder eval below (a stronger, stationary signal).
        eval_callback = MaskableEvalCallback(
            eval_env,
            log_path="./logs/results2/",
            eval_freq=20_000,
            n_eval_episodes=30,
            deterministic=True,
            render=False,
        )

        # 3.2: Self-play snapshots update all_opponents (training pool in main process).
        selfplay_callback = SelfPlaySnapshotCallback(pool=all_opponents, freq=100_000, max_snapshots=5)
        # 4: Periodic ladder eval against a strong minmax bot; owns best-model selection.
        ladder_callback = LadderEvalCallback(
            env_id="black_hole_env/BlackHolePlaneEnv-v1",
            env_kwargs={"jiggle_steps": args.jiggle_steps, "sparse_scoring": args.sparse_scoring},
            bot_depth=args.ladder_eval_depth,
            n_rounds=args.ladder_eval_rounds,
            freq=args.ladder_eval_freq,
            seed=args.seed,
            best_model_save_path="./logs/best_model2/",
        )
        wandb_callback = WandbCallback(verbose=1)
        callbacks = CallbackList([eval_callback, selfplay_callback, ladder_callback, wandb_callback])

        model.learn(args.total_timesteps, callback=callbacks)
        if ladder_callback.best_model_saved:
            model = MaskablePPO.load(
                ladder_callback.saved_model_path,
                env=env,
                tensorboard_log="./logs/tensorboard/",
                seed=args.seed,
            )
            print(f"Selected best ladder checkpoint from step "
                  f"{ladder_callback.best_timestep} for final output.")
        model.save(f"models/{model_name}")
        print(f"Model saved successfully to models/{model_name}.zip")

        mean_reward, std_reward = evaluate_policy(model, eval_env, n_eval_episodes=30)
        print(f"Mean reward: {mean_reward:.2f} +/- {std_reward:.2f}")

        provenance = save_provenance(
            model_name=model_name,
            args=args,
            env_id="black_hole_env/BlackHolePlaneEnv-v1",
            policy="CnnPolicy",
            steps_trained=args.total_timesteps,
            mean_reward=mean_reward,
            std_reward=std_reward,
            effective_opponents={
                **effective_opponents,
                "self_play": {"snapshot_frequency": 100_000, "max_snapshots": 5},
            },
            training_configuration={
                "initialization": {
                    "mode": "continued" if args.agent_model else "new",
                    "parent_model": args.agent_model,
                },
                "n_envs": N_ENVS,
                "policy_kwargs": {
                    "features_extractor_class": "black_hole.cnn.BlackHoleCNN",
                    "features_extractor_kwargs": {"features_dim": 256},
                    "net_arch": {"pi": [64], "vf": [64]},
                },
                "new_model_ppo_defaults": {
                    "learning_rate": 3e-4,
                    "batch_size": 64,
                    "n_steps": 2048,
                },
                "eval": {"frequency": 20_000, "episodes": 30},
                "ladder_eval": {
                    "depth": args.ladder_eval_depth,
                    "rounds": args.ladder_eval_rounds,
                    "frequency": args.ladder_eval_freq,
                    "selected_checkpoint_timestep": ladder_callback.best_timestep,
                    "selected_rank": (
                        list(ladder_callback.best_rank)
                        if ladder_callback.best_model_saved else None
                    ),
                },
            },
        )

        # Record parent lineage in W&B so the artifact graph mirrors `parent_model`.
        if args.agent_model:
            parent_name = Path(args.agent_model).stem
            try:
                run.use_artifact(f"{parent_name}:latest")
            except Exception as e:
                print(f"Parent artifact '{parent_name}' not in W&B (not yet backfilled?): {e}")

        artifact = wandb.Artifact(name=model_name, type="model", metadata=provenance)
        artifact.add_file(f"models/{model_name}.zip")
        if ladder_callback.best_model_saved:
            artifact.add_file(ladder_callback.saved_model_path, name="best_model.zip")
        run.log_artifact(artifact, aliases=["latest"])

    print("Starting inference loop...")
    video_path = setup_video_output(process_start, args)

    inf_env = gym.make("black_hole_env/BlackHolePlaneEnv-v1",
                       render_mode="rgb_array",
                       jiggle_steps=args.jiggle_steps,
                       sparse_scoring=args.sparse_scoring)
    inf_env = maybe_regret_shaping(inf_env, args)
    inf_env = RecordVideo(inf_env, video_path, episode_trigger=lambda x: True, fps=4)
    if all_opponents:
        inf_env = OpponentPoolManager(inf_env, all_opponents)
    inf_env = PlaneOpponentWrapper(
        inf_env,
        make_opponent_callback(all_opponents, get_plane_opponent_action),
        forced_player=args.forced_player,
    )

    run_inference_loop(inf_env, model, args)

    run.finish()
    clear_pending_invocation()


if __name__ == '__main__':
    main()
