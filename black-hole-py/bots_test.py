import unittest

from black_hole_env.envs.black_hole_game import Board

import bots


class BotsTestCase(unittest.TestCase):
    def test_spiral(self):
        coords = list(bots.spiral())
        print(coords)
        self.assertEqual(coords, [
            # i++, j--
            (0, 5, 0), (1, 4, 0), (2, 3, 0), (3, 2, 0), (4, 1, 0), (5, 0, 0),
            # i--, k++
            (4, 0, 1), (3, 0, 2), (2, 0, 3), (1, 0, 4), (0, 0, 5),
            # j++, k--
            (0, 1, 4), (0, 2, 3), (0, 3, 2), (0, 4, 1),
            # i++, j--
            (1, 3, 1), (2, 2, 1), (3, 1, 1),
            # i--, k++
            (2, 1, 2), (1, 1, 3),
            # j++, k--
            (1, 2, 2)
        ])

    def test_hug_left(self):
        coords = list(bots.hug_left())
        print(coords)
        self.assertEqual(len(set(coords)), 21)

    def test_minmax_base_case(self):
        board = Board()
        # Fill 19 cells, so 2 cells remain.
        # Total cells: 21. Next move is player 2 (-10).
        moves = [
            (0, 0), (1, 0), (1, 1), (2, 0), (2, 1), (2, 2),
            (3, 0), (3, 1), (3, 2), (3, 3), (4, 0), (4, 1),
            (4, 2), (4, 3), (4, 4), (5, 0), (5, 1), (5, 2),
            (5, 3)
        ]
        for r, c in moves:
            board = board.play(r, c)

        # 2 cells remaining: (5, 4) and (5, 5)
        # Player 2 plays. They should minimize the score.
        cell, score = bots.minmax(board)
        self.assertIn((cell.row, cell.col), [(5, 4), (5, 5)])
        self.assertIsInstance(score, int)

    def test_maxmin_recursive(self):
        board = Board()
        # Fill 18 cells, 3 remain.
        # Next move is player 1 (10).
        moves = [
            (0, 0), (1, 0), (1, 1), (2, 0), (2, 1), (2, 2),
            (3, 0), (3, 1), (3, 2), (3, 3), (4, 0), (4, 1),
            (4, 2), (4, 3), (4, 4), (5, 0), (5, 1), (5, 2)
        ]
        for r, c in moves:
            board = board.play(r, c)

        # Player 1 wants to maximize the score
        cell, score = bots.maxmin(board)
        self.assertIn((cell.row, cell.col), [(5, 3), (5, 4), (5, 5)])
        self.assertIsInstance(score, int)


if __name__ == '__main__':
    unittest.main()
