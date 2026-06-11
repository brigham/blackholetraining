import numpy as np
import pytest

from black_hole_env.envs.black_hole_plane_env import BlackHolePlaneEnv, P1_SAFE_PLANE, P2_SAFE_PLANE, SCORE_PLANE


def make_v1():
    return BlackHolePlaneEnv(obs_version=1)


def test_observation_space_shape():
    env = make_v1()
    obs, _ = env.reset()
    assert obs.shape == (26, 6, 6)


def test_safe_piece_hidden_in_value_planes():
    """A cell that is locked-in (safe) must not appear in planes 0-19 but must appear in the safe plane."""
    env = make_v1()
    env.reset()

    # The top cell (row=0, col=0) has no neighbors at all except row=1; fill all its
    # neighbors so it becomes safe.  The first piece placed is value +1 at some cell.
    # Easiest: play a full game until we observe at least one safe cell, then check invariants.
    for _ in range(20):
        if env.board.is_game_over():
            break
        masks = env.action_masks()
        valid = np.where(masks)[0]
        env.step(valid[0])

    obs = env._get_obs_v1()
    cells = np.asarray(env.board.dangerous_cells)
    opens = np.asarray(env.board.open_counts)
    safe_mask = (opens == 0) & (cells != 0)

    # For every safe cell, it must be absent from the 20 identity planes and present in safe planes.
    tril_r, tril_c = np.tril_indices(6)
    for idx in range(21):
        if not safe_mask[idx]:
            continue
        r, c = tril_r[idx], tril_c[idx]
        val = int(cells[idx])
        # Not in value planes
        for plane in range(20):
            assert obs[plane, r, c] == 0.0, (
                f"Safe piece (val={val}) at ({r},{c}) should not appear in value plane {plane}"
            )
        # In the correct safe plane
        if val > 0:
            assert obs[P1_SAFE_PLANE, r, c] == 1.0
        else:
            assert obs[P2_SAFE_PLANE, r, c] == 1.0


def test_full_random_playout_coverage():
    """Every valid cell should appear exactly once across open planes + safe planes + empty plane."""
    env = make_v1()
    env.reset()

    steps = 0
    while not env.board.is_game_over() and steps < 20:
        masks = env.action_masks()
        valid = np.where(masks)[0]
        action = valid[np.random.randint(len(valid))]
        env.step(action)
        steps += 1

        obs = env._get_obs_v1()
        # Sum over planes 0-19 (open identity) + planes 23-24 (safe) + plane 20 (empty)
        coverage = (
            obs[0:20].sum(axis=0) +
            obs[P1_SAFE_PLANE] +
            obs[P2_SAFE_PLANE] +
            obs[20]  # empty plane
        )
        valid_mask = obs[21]  # valid board mask
        # Every valid cell should be covered exactly once
        assert np.allclose(coverage[valid_mask == 1], 1.0), (
            f"At step {steps}: coverage mismatch\n{coverage}"
        )


def test_score_plane_at_terminal():
    """At game end, score_plane * 55 should equal banked_score (non-sparse board)."""
    env = make_v1()
    env.reset()

    terminated = False
    while not terminated:
        masks = env.action_masks()
        valid = np.where(masks)[0]
        action = valid[np.random.randint(len(valid))]
        _, _, terminated, _, _ = env.step(action)

    obs = env._get_obs_v1()
    score_plane_val = obs[SCORE_PLANE, 0, 0]
    banked = env.board.banked_score
    assert abs(score_plane_val * 55.0 - banked) < 1e-3, (
        f"score_plane*55={score_plane_val*55:.3f} != banked={banked}"
    )
