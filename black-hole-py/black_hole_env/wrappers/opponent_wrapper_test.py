import unittest

import numpy as np

from black_hole_env.envs import BlackHoleEnv
from black_hole_env.envs.black_hole_game import print_board
from black_hole_env.wrappers.opponent_wrapper import OpponentWrapper, get_opponent_action

AGENT_IS_PLAYER_1_SEED = 101

AGENT_IS_PLAYER_2_SEED = 100


class OpponentWrapperTestCase(unittest.TestCase):
    def setUp(self):
        self.env = OpponentWrapper(BlackHoleEnv())

    def test_reset_player1(self):
        obs, info = self.env.reset(seed=AGENT_IS_PLAYER_1_SEED)
        self.assertTrue(info['agent_is_player_1'])
        self.assertEqual(info['agent_slot'], 1)
        # Agent is P1, so board is not inverted
        self.assertTrue(np.all(obs >= 0))

    def test_reset_player2(self):
        obs, info = self.env.reset(seed=AGENT_IS_PLAYER_2_SEED)
        self.assertFalse(info['agent_is_player_1'])
        self.assertEqual(info['agent_slot'], 2)
        # Agent is P2, opponent (P1) makes the first move.
        # Board should have one piece and be inverted.
        self.assertEqual(np.sum(obs != 0), 1)
        self.assertTrue(np.all(obs <= 0))

    def test_step(self):
        obs, info = self.env.reset(seed=AGENT_IS_PLAYER_1_SEED)

        # Agent is P1, takes first turn.
        # There should be 21 empty cells.
        self.assertEqual(np.sum(obs == 0), 21)
        obs, reward, terminated, truncated, info = self.env.step(0)

        # After agent and opponent move, there should be 19 empty cells.
        self.assertEqual(np.sum(obs == 0), 19)
        self.assertTrue(info['agent_is_player_1'])
        self.assertEqual(info['agent_slot'], 1)

    def test_get_opponent_action_random(self):
        observation = np.zeros(21)
        env = BlackHoleEnv()
        board = env.board
        action = get_opponent_action(observation, env, board)
        self.assertIn(action, range(21))

    def test_get_opponent_action_smart(self):
        observation = np.ones(21)
        observation[0] = 0
        observation[1] = 0
        env = BlackHoleEnv()
        env.reset(seed=100)
        board = env.board
        # Let's manually play on all but the first two cells
        for row in range(6):
            for col in range(row + 1):
                if row == 0 and col == 0:
                    continue
                if row == 1 and col == 0:
                    continue
                board = board.play(row, col)

        print_board(board)
        board.play(0, 0)
        play0 = board.score()
        board.undo()

        board.play(1, 0)
        play1 = board.score()
        board.undo()

        print(play0, play1)

        action = get_opponent_action(observation, env, board)
        # This is tricky to test without re-implementing the logic.
        # Let's just check it returns one of the two available actions.
        self.assertEqual(action, 0)


if __name__ == '__main__':
    unittest.main()
