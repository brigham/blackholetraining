import unittest

from black_hole_env.envs import BlackHoleEnv
from black_hole_env.wrappers.augmentation_wrapper import SIZE
from .augmentation_wrapper import row_col_to_ijk, ijk_to_row_col, AugmentationWrapper
from .opponent_wrapper import OpponentWrapper


class AugmentationWrapperTestCase(unittest.TestCase):
    def test_row_col_to_ijk(self):
        bottom_left_corner = row_col_to_ijk(5, 0)
        self.assertEqual(bottom_left_corner, (0, 5, 0))
        for row in range(SIZE):
            for col in range(row + 1):
                i, j, k = row_col_to_ijk(row, col)
                # They should sum to SIZE - 1.
                self.assertEqual(i + j + k, 5)
                row_back, col_back = ijk_to_row_col(i, j, k)
                self.assertEqual(row, row_back)
                self.assertEqual(col, col_back)

    def test_AugmentationWrapper_flip_jk(self):
        env = BlackHoleEnv()
        env = AugmentationWrapper(env, transform="flip_jk")
        obs, _ = env.reset(seed=100)
        # Fill the board
        for i in range(20):
            obs, _, _, _, _ = env.step(i)
        board = env.unwrapped.board
        # spot check the edges
        self.assertEqual(board.at(1, 1), -1)
        self.assertEqual(board.at(1, 0), 2)
        self.assertEqual(board.at(5, 0), 0)
        self.assertEqual(board.at(5, 5), -8)

    def test_AugmentationWrapper_rotate120(self):
        env = BlackHoleEnv()
        env = AugmentationWrapper(env, transform="rotate120")
        obs, _ = env.reset(seed=100)
        # Fill the board
        for i in range(20):
            obs, _, _, _, _ = env.step(i)
        board = env.unwrapped.board
        # spot check the corners
        self.assertEqual(board.at(0, 0), 0)
        self.assertEqual(board.at(5, 0), 1)
        self.assertEqual(board.at(5, 5), -8)

    def test_AugmentationWrapper_wraps_OpponentWrapper(self):
        # Initialize the base environment
        base_env = BlackHoleEnv()

        # Wrap with the opponent wrapper first (inner)
        # Using a dummy opponent policy for the sake of the test
        def dummy_opponent_policy(obs, *args):
            # Play the first open action
            for idx, val in enumerate(obs):
                if val == 0:
                    return idx
            return 0

        opponent_env = OpponentWrapper(base_env, opponent_policy=dummy_opponent_policy)

        # Wrap with the augmentation wrapper last (outer)
        env = AugmentationWrapper(opponent_env, transform="rotate120")

        obs, _ = env.reset(seed=100)
        self.assertEqual(obs[-1], -1)

        # The opponent wrapper (inner) should see the un-augmented board.
        obs, _, _, _, _ = env.step(0)
        self.assertEqual(obs[0], 1)
        self.assertEqual(obs[-1], -1)

        unaugmented_board = env.unwrapped.board
        self.assertEqual(unaugmented_board.at(0, 0), 1)
        self.assertEqual(unaugmented_board.at(5, 0), -1)


if __name__ == '__main__':
    unittest.main()
