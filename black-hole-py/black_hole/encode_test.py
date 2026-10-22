import numpy as np
import pytest

from black_hole.az_net import OBS_PLANES_V2, encode_obs_v2, encode_obs


def test_encode_obs_v2_empty():
    cells = np.zeros((1, 21), dtype=np.int8)
    p1_to_move = np.array([1], dtype=np.int8)
    obs = encode_obs_v2(cells, p1_to_move)
    assert obs.shape == (1, OBS_PLANES_V2, 6, 6)
    # Check valid plane (21) has 21 ones
    assert obs[0, 21].sum() == 21.0
    # Empty plane (20) has 21 ones
    assert obs[0, 20].sum() == 21.0
    # Safe planes (24, 25) are all zero
    assert obs[0, 24].sum() == 0.0
    assert obs[0, 25].sum() == 0.0
    # Signed open value (26) is zero
    assert obs[0, 26].sum() == 0.0
    # Seat (22) is 1.0 everywhere
    assert np.all(obs[0, 22] == 1.0)
    # Next piece (23) is 0.1
    assert np.allclose(obs[0, 23], 0.1)
    # Banked score (27) is 0.0
    assert np.all(obs[0, 27] == 0.0)


def test_encode_obs_v2_safe_corner():
    # Corner 0 has neighbors 1 and 2.
    # Play P1 piece 1 at 0, P2 piece -1 at 1, P1 piece 2 at 2.
    cells = np.zeros((1, 21), dtype=np.int8)
    cells[0, 0] = 1   # corner 0
    cells[0, 1] = -1  # neighbor 1
    cells[0, 2] = 2   # neighbor 2
    # P2 to move
    p1_to_move = np.array([0], dtype=np.int8)
    obs = encode_obs_v2(cells, p1_to_move)

    # From P2's view, cell 0 has piece 1 (P1, so opponent).
    # Cell 0 has 0 empty neighbors -> it is SAFE!
    # It should be in opponent safe plane (plane 25) at (row 0, col 0), NOT in plane 10.
    assert obs[0, 25, 0, 0] == 1.0
    assert obs[0, 10, 0, 0] == 0.0
    assert obs[0, 26, 0, 0] == 0.0  # Safe piece has 0 in signed open value plane

    # P1 is ahead by 1 in banked score (cell 0 value 1 is safe).
    # Mover is P2, so mover banked score is -1/55.0.
    assert np.allclose(obs[0, 27], -1.0 / 55.0)


def test_encode_obs_dispatch():
    cells = np.zeros((2, 21), dtype=np.int8)
    turn = np.array([1, 0], dtype=np.int8)
    obs2 = encode_obs(OBS_PLANES_V2, cells, turn)
    assert obs2.shape == (2, OBS_PLANES_V2, 6, 6)
