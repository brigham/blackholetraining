import argparse
import json
from argparse import Namespace

from black_hole import training


def make_args(**overrides):
    values = {
        "opponent_models": [],
        "agent_model": None,
        "skip_training": False,
        "jiggle_steps": 0,
        "ent_coef": 0.01,
        "gamma": 0.99,
        "heuristic_models": [],
        "forced_player": None,
        "sparse_scoring": False,
        "total_timesteps": 200_000,
        "random_opponent": False,
        "regret_shaping": False,
        "regret_max_empties": 12,
        "seed": None,
        "augment": True,
        "ladder_eval_depth": 6,
        "ladder_eval_rounds": 30,
        "ladder_eval_freq": 50_000,
    }
    values.update(overrides)
    return Namespace(**values)


def test_common_parser_exposes_seed():
    parser = argparse.ArgumentParser()
    training.add_common_train_args(parser)

    args = parser.parse_args(["--seed", "17"])

    assert args.seed == 17


def test_functional_args_capture_complete_behavior_configuration():
    args = make_args(
        opponent_models=["second.zip", "first.zip"],
        heuristic_models=["SecondBot", "FirstBot"],
        jiggle_steps=3,
        ent_coef=0.02,
        gamma=0.95,
        forced_player=2,
        sparse_scoring=True,
        augment=False,
        total_timesteps=123,
        random_opponent=True,
        regret_shaping=True,
        regret_max_empties=9,
        seed=17,
        ladder_eval_depth=5,
        ladder_eval_rounds=40,
        ladder_eval_freq=60_000,
    )

    functional = training.get_functional_args(args)

    assert functional == {
        "opponent_models": ["first.zip", "second.zip"],
        "heuristic_models": ["FirstBot", "SecondBot"],
        "jiggle_steps": 3,
        "ent_coef": 0.02,
        "gamma": 0.95,
        "forced_player": 2,
        "sparse_scoring": True,
        "augment": False,
        "total_timesteps": 123,
        "random_opponent": True,
        "regret_shaping": True,
        "regret_max_empties": 9,
        "seed": 17,
        "ladder_eval_depth": 5,
        "ladder_eval_rounds": 40,
        "ladder_eval_freq": 60_000,
    }


def test_effective_opponents_distinguish_defaults_from_random():
    defaults = ("FirstBot", "SecondBot")

    default_pool = training.get_effective_opponent_configuration(make_args(), defaults)
    random_pool = training.get_effective_opponent_configuration(
        make_args(random_opponent=True), defaults)
    configured_pool = training.get_effective_opponent_configuration(
        make_args(heuristic_models=["ConfiguredBot"]), defaults)

    assert default_pool == {
        "mode": "default_heuristic_pool",
        "model_paths": [],
        "heuristic_specs": ["FirstBot", "SecondBot"],
    }
    assert random_pool["mode"] == "random_fallback"
    assert random_pool["heuristic_specs"] == []
    assert configured_pool["mode"] == "configured_pool"
    assert configured_pool["heuristic_specs"] == ["ConfiguredBot"]


def test_save_provenance_records_replay_information(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(training, "capture_source_state", lambda: {"git_commit": "abc123"})
    monkeypatch.setattr(training, "capture_runtime", lambda: {"python": "test"})
    args = make_args(random_opponent=True, regret_shaping=True, seed=17)
    argv = ["train2.py", "--random-opponent", "--regret-shaping", "--seed", "17"]
    opponents = {"mode": "random_fallback", "model_paths": [], "heuristic_specs": []}

    provenance = training.save_provenance(
        model_name="test_model_v0",
        args=args,
        env_id="test/Env-v1",
        policy="CnnPolicy",
        steps_trained=200_000,
        mean_reward=1.5,
        std_reward=0.5,
        effective_opponents=opponents,
        training_configuration={"n_envs": 8},
        argv=argv,
    )

    saved = json.loads((tmp_path / "models" / "test_model_v0.json").read_text())
    assert saved == provenance
    assert saved["schema_version"] == 2
    assert saved["arguments"]["random_opponent"] is True
    assert saved["arguments"]["regret_shaping"] is True
    assert saved["arguments"]["seed"] == 17
    assert saved["invocation"]["argv"] == argv
    assert saved["invocation"]["canonical_command"].endswith(
        "train2.py --random-opponent --regret-shaping --seed 17")
    assert saved["invocation"]["recommended_replay_command"] == (
        "uv run train2.py --random-opponent --regret-shaping --seed 17")
    assert saved["effective_opponents"] == opponents
    assert saved["training_configuration"] == {"n_envs": 8}
    assert saved["source"]["git_commit"] == "abc123"
    assert saved["runtime"]["python"] == "test"


def test_pending_invocation_is_written_atomically_and_can_be_cleared(tmp_path):
    path = tmp_path / "models" / "pending_run.json"
    args = make_args(total_timesteps=123, seed=17)
    argv = ["train2.py", "--total-timesteps", "123", "--seed", "17"]

    saved_path = training.save_pending_invocation(args, argv=argv, out_path=path)

    assert saved_path == path
    saved = json.loads(path.read_text())
    assert saved["status"] == "pending"
    assert saved["arguments"]["total_timesteps"] == 123
    assert saved["invocation"]["argv"] == argv
    assert not path.with_suffix(".json.tmp").exists()

    training.clear_pending_invocation(path)
    assert not path.exists()


def test_provenance_arg_preserves_false_values():
    provenance = {"hyperparameters": {"sparse_scoring": False}}

    assert training._provenance_arg(provenance, "sparse_scoring") is False
