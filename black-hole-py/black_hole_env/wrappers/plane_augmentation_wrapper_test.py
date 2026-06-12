import unittest

import numpy as np

from black_hole_env.envs.black_hole_plane_env import (
    BlackHolePlaneEnv,
    VALID_BOARD_MASK_PLANE,
    CURRENT_TURN_PLANE,
    P1_SAFE_PLANE,
    P2_SAFE_PLANE,
    SCORE_PLANE,
)
from black_hole_env.wrappers.plane_augmentation_wrapper import (
    PlaneAugmentationWrapper,
    lift_to_grid_maps,
    GRID_SIZE,
    N_ACTIONS,
)
from black_hole_env.wrappers.plane_opponent_wrapper import PlaneOpponentWrapper


class TestLiftToGridMaps(unittest.TestCase):
    def setUp(self):
        self.maps = lift_to_grid_maps()
        tril_r, tril_c = np.tril_indices(GRID_SIZE)
        self.triangle_indices = set(int(r * GRID_SIZE + c) for r, c in zip(tril_r, tril_c))
        self.out_of_triangle = set(range(N_ACTIONS)) - self.triangle_indices

    def test_valid_permutations(self):
        for name, m in self.maps.items():
            self.assertEqual(sorted(m), list(range(N_ACTIONS)),
                             f"Map '{name}' is not a valid permutation of 0..35")

    def test_out_of_triangle_identity(self):
        for name, m in self.maps.items():
            for i in self.out_of_triangle:
                self.assertEqual(m[i], i,
                                 f"Map '{name}': out-of-triangle index {i} should map to itself")

    def test_corners_permute_among_corners(self):
        corners = {0, 30, 35}
        for name, m in self.maps.items():
            for c in corners:
                self.assertIn(m[c], corners,
                              f"Map '{name}': corner {c} maps to {m[c]}, not in {corners}")


class TestObservationConsistency(unittest.TestCase):
    def _run_obs_consistency(self, obs_version, transform_name):
        maps = lift_to_grid_maps()
        m = maps[transform_name]
        base_env = BlackHolePlaneEnv(obs_version=obs_version)
        env = PlaneAugmentationWrapper(base_env, transform=transform_name)
        obs, _ = env.reset(seed=42)

        C = obs.shape[0]

        for _ in range(21):
            if base_env.board.is_game_over():
                break
            inner = base_env._get_obs()
            expected = inner.reshape(C, N_ACTIONS)[:, m].reshape(C, GRID_SIZE, GRID_SIZE)
            np.testing.assert_array_equal(
                obs, expected,
                err_msg=f"obs_version={obs_version}, transform={transform_name}"
            )
            # Invariant planes
            np.testing.assert_array_equal(obs[VALID_BOARD_MASK_PLANE], inner[VALID_BOARD_MASK_PLANE])
            np.testing.assert_array_equal(obs[CURRENT_TURN_PLANE], inner[CURRENT_TURN_PLANE])
            if obs_version == 1:
                np.testing.assert_array_equal(obs[SCORE_PLANE], inner[SCORE_PLANE])

            valid = np.where(env.action_masks())[0]
            if len(valid) == 0:
                break
            obs, _, terminated, truncated, _ = env.step(valid[0])
            if terminated or truncated:
                break

    def test_all_transforms_v0(self):
        for name in lift_to_grid_maps():
            with self.subTest(transform=name):
                self._run_obs_consistency(0, name)

    def test_all_transforms_v1(self):
        for name in lift_to_grid_maps():
            with self.subTest(transform=name):
                self._run_obs_consistency(1, name)


class TestNoIllegalMoves(unittest.TestCase):
    def test_random_episodes(self):
        base_env = BlackHolePlaneEnv(obs_version=1)
        env = PlaneAugmentationWrapper(base_env)
        for episode in range(20):
            obs, _ = env.reset(seed=episode)
            done = False
            while not done:
                valid = np.where(env.action_masks())[0]
                self.assertGreater(len(valid), 0)
                action = valid[env.np_random.integers(len(valid))]
                obs, reward, terminated, truncated, info = env.step(action)
                self.assertNotEqual(reward, -100,
                                    f"Episode {episode}: got reward -100 (illegal move)")
                self.assertNotIn("error", info,
                                 f"Episode {episode}: info['error'] present: {info.get('error')}")
                done = terminated or truncated


class TestStacksOverPlaneOpponentWrapper(unittest.TestCase):
    def test_wraps_plane_opponent_wrapper(self):
        base_env = BlackHolePlaneEnv(obs_version=1)
        opponent_env = PlaneOpponentWrapper(base_env, forced_player=1)
        env = PlaneAugmentationWrapper(opponent_env, transform="rotate120")

        _, _ = env.reset(seed=7)

        for _ in range(5):
            if base_env.board.is_game_over():
                break
            filled_before = base_env.board.filled
            valid = np.where(env.action_masks())[0]
            self.assertGreater(len(valid), 0)
            _, reward, terminated, truncated, _ = env.step(valid[0])
            self.assertNotEqual(reward, -100)
            if terminated or truncated:
                break
            # agent + opponent both played → filled advances by 2
            self.assertEqual(base_env.board.filled, filled_before + 2)


class TestSafePlanev1(unittest.TestCase):
    def test_safe_planes_permuted_correctly(self):
        maps = lift_to_grid_maps()
        for transform_name, m in maps.items():
            with self.subTest(transform=transform_name):
                base_env = BlackHolePlaneEnv(obs_version=1)
                env = PlaneAugmentationWrapper(base_env, transform=transform_name)
                obs, _ = env.reset(seed=99)

                found_safe = False
                for _ in range(21):
                    if base_env.board.is_game_over():
                        break
                    cells = np.asarray(base_env.board.dangerous_cells)
                    opens = np.asarray(base_env.board.open_counts)
                    if ((opens == 0) & (cells != 0)).any():
                        found_safe = True
                        inner = base_env._get_obs()
                        C = inner.shape[0]
                        expected = inner.reshape(C, N_ACTIONS)[:, m].reshape(C, GRID_SIZE, GRID_SIZE)
                        np.testing.assert_array_equal(
                            obs[P1_SAFE_PLANE], expected[P1_SAFE_PLANE],
                            err_msg=f"P1_SAFE_PLANE mismatch for transform={transform_name}"
                        )
                        np.testing.assert_array_equal(
                            obs[P2_SAFE_PLANE], expected[P2_SAFE_PLANE],
                            err_msg=f"P2_SAFE_PLANE mismatch for transform={transform_name}"
                        )
                        break
                    valid = np.where(env.action_masks())[0]
                    if len(valid) == 0:
                        break
                    obs, _, terminated, truncated, _ = env.step(valid[0])
                    if terminated or truncated:
                        break

                if not found_safe:
                    self.skipTest(f"No safe cells appeared during game for transform={transform_name}")


if __name__ == "__main__":
    unittest.main()
