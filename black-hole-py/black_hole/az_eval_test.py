import json

import numpy as np
import pytest

from black_hole.az_eval import grade_moves, load_labeled, margin_to_value, random_baseline

# Ply 18, P1 to move; exact P1-perspective child margins 4 -> +6, 12 -> +26, 1 -> +12.
P1_REC = {"ply": 18, "next_move": 10, "score": 26,
          "cells": [-2, 0, -5, -9, 0, 2, 4, -3, -8, 8, 9, 3, 0, -4, 7, 6, 5, 1, -1, -7, -6],
          "moves": [{"move": 4, "score": 6}, {"move": 12, "score": 26}, {"move": 1, "score": 12}]}
# P2 to move (minimizes the P1 margin): 0 is a draw, 3 a P1 win.
P2_REC = {"ply": 1, "next_move": -1, "score": 0,
          "cells": [1] + [0] * 20,
          "moves": [{"move": 2, "score": 0}, {"move": 3, "score": 2}]}


@pytest.fixture
def data(tmp_path):
    p = tmp_path / "set.jsonl"
    p.write_text("\n".join(json.dumps(r) for r in (P1_REC, P2_REC)) + "\n")
    return load_labeled(p)


def test_grade_moves(data):
    g = grade_moves(data, np.array([1, 3]))
    assert g["regret"].tolist() == [14.0, 2.0]
    assert g["optimal"].tolist() == [False, False]
    # P1 still wins (+12 vs +26): no flip. P2 turns a draw into a loss: flip.
    assert g["flip"].tolist() == [False, True]
    g = grade_moves(data, np.array([12, 2]))
    assert g["optimal"].all() and not g["flip"].any()


def test_grade_rejects_illegal(data):
    with pytest.raises(ValueError):
        grade_moves(data, np.array([0, 2]))


def test_random_baseline(data):
    r = random_baseline(data)
    assert r["by_ply"][18]["optimal_pct"] == pytest.approx(100 / 3)
    assert r["by_ply"][18]["regret"] == pytest.approx((20 + 0 + 14) / 3)
    assert r["by_ply"][1]["flip_pct"] == pytest.approx(50)


def test_margin_to_value():
    m = np.array([-30.0, -4.0, 0.0, 12.0, 26.0])
    clip = margin_to_value(m, "clip", 8)
    assert clip.tolist() == [-1.0, -0.5, 0.0, 1.0, 1.0]
    t = margin_to_value(m, "tanh", 8)
    assert np.all(np.diff(t) > 0)  # strictly monotone: no saturation ties
