from types import SimpleNamespace

import pytest

from black_hole.training import (
    LadderEvalCallback,
    _summarize_ladder_margins,
    _terminal_agent_margin,
)


def make_callback(n_rounds=30):
    return LadderEvalCallback("test/env", {}, n_rounds=n_rounds)


@pytest.mark.parametrize("n_rounds", [0, 1, 3, 29])
def test_ladder_eval_requires_balanced_round_count(n_rounds):
    with pytest.raises(ValueError, match="positive even"):
        make_callback(n_rounds)


def test_ladder_eval_has_a_deterministic_default_seed():
    assert make_callback().seed == 0


def test_ladder_rank_compares_outcome_before_margin():
    winning_result = _summarize_ladder_margins({1: [1.0], 2: [-10.0]})
    close_losses = _summarize_ladder_margins({1: [-1.0], 2: [-1.0]})

    assert winning_result.rank > close_losses.rank


def test_ladder_margin_weights_player_slots_equally():
    result = _summarize_ladder_margins({1: [10.0, 10.0, 10.0], 2: [-2.0]})

    assert result.p1_margin == 10.0
    assert result.p2_margin == -2.0
    assert result.mean_margin == 4.0


def test_terminal_margin_uses_board_score_and_agent_perspective():
    info = {"board": SimpleNamespace(score=lambda: 7)}

    assert _terminal_agent_margin(info, 1) == 7.0
    assert _terminal_agent_margin(info, 2) == -7.0


def test_saved_model_path_is_only_available_when_configured(tmp_path):
    assert make_callback().saved_model_path is None

    callback = LadderEvalCallback(
        "test/env", {}, best_model_save_path=str(tmp_path))

    assert callback.saved_model_path == str(tmp_path / "best_model.zip")
