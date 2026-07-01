import cProfile
import time
import unittest

from black_hole_env.envs.black_hole_game import print_board
from black_hole_env.envs.mutable_black_hole_game import Board, Cell

from black_hole import bots
from black_hole.bots import EvenSmarterEdgeHuggerBot, DeeperEdgeHuggerBot, MuchDeeperEdgeHuggerBot, TwoLevelsDeeperEdgeHuggerBot


class BotsTestCase(unittest.TestCase):
    def setUp(self):
        import random
        import numpy as np
        random.seed(42)
        np.random.seed(42)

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
        self.assertIn(cell, [19, 20])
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
        self.assertIn(cell, [18, 19, 20])
        self.assertIsInstance(score, int)

    _ALL_CELLS = [
        Cell(row, col)
        for row in range(6)
        for col in range(row + 1)
    ]

    _CELLS = {
        c: i for i, c in enumerate(_ALL_CELLS)
    }

    def test_EvenSmarterEdgeHuggerBot_weak_point(self):
        board = Board()
        bot = EvenSmarterEdgeHuggerBot(shuffle=False)
        # The bot seems to make a mistake with this configuration.
        # We will check that the bot makes the expected moves.
        moves = [
            (5, 0), (4, 4), (4, 0), (5, 5), (3, 0), (0, 0),
            (2, 0), (5, 1), (1, 0), (4, 1), (3, 1), (5, 2), (2, 1),
            (5, 3), (2, 2), (4, 3), None, (5, 4), None, (4, 2)
        ]
        for idx, cell in enumerate(moves):
            print_board(board)
            if idx % 2 == 0:
                actual = bot.get_opponent_action(None, None, board)
                if cell is not None:
                    # This is a heuristic bot that cheats and uses the board, doesn't
                    # need the other args normally.
                    expected = self._CELLS[Cell(cell[0], cell[1])]
                    self.assertEqual(expected, actual, f"for {board.next_move()}")
                    board = board.play(cell[0], cell[1])
                else:
                    actual_cell = self._ALL_CELLS[actual]
                    print(f"Bot wants to play {actual} - {actual_cell} for {board.next_move()}.")
                    board = board.play(actual_cell.row, actual_cell.col)
            else:
                board = board.play(cell[0], cell[1])

    def test_DeeperEdgeHuggerBot_perf(self):
        board = Board()
        bot = DeeperEdgeHuggerBot()

        for idx in range(20):
            print_board(board)
            if idx % 2 == 0:
                if board.next_move() == 7:
                    def run_a_lot():
                        for i in range(20):
                            bot.get_opponent_action(None, None, board)

                    cProfile.runctx('run_a_lot()', globals=globals(), locals=locals(),
                                    filename='timing')

                actual = bot.get_opponent_action(None, None, board)

                actual_cell = self._ALL_CELLS[actual]
                print(f"Bot wants to play {actual} - {actual_cell} for {board.next_move()}.")
                board = board.play(actual_cell.row, actual_cell.col)
            else:
                for row in range(6):
                    for col in range(row + 1):
                        if board.at(row, col) == 0:
                            board = board.play(row, col)
                            break
                    else:
                        continue
                    break

    def test_MuchDeeperEdgeHuggerBot_perf(self):
        board = Board()
        bot = MuchDeeperEdgeHuggerBot()

        for idx in range(20):
            print_board(board)
            if idx % 2 == 0:
                bot.get_opponent_action(None, None, board)

                start_time = time.perf_counter()
                actual = bot.get_opponent_action(None, None, board)
                end_time = time.perf_counter()
                print(f"Took {end_time - start_time} for {board.next_move()}")

                actual_cell = self._ALL_CELLS[actual]
                print(f"Bot wants to play {actual} - {actual_cell} for {board.next_move()}.")
                board = board.play(actual_cell.row, actual_cell.col)
            else:
                for row in range(6):
                    for col in range(row + 1):
                        if board.at(row, col) == 0:
                            board = board.play(row, col)
                            break
                    else:
                        continue
                    break

    def test_TwoLevelsDeeperEdgeHuggerBot_perf(self):
        board = Board()
        bot = TwoLevelsDeeperEdgeHuggerBot()

        for idx in range(20):
            print_board(board)
            if idx % 2 == 0:
                bot.get_opponent_action(None, None, board)

                start_time = time.perf_counter()
                actual = bot.get_opponent_action(None, None, board)
                end_time = time.perf_counter()
                print(f"Took {end_time - start_time} for {board.next_move()}")

                actual_cell = self._ALL_CELLS[actual]
                print(f"Bot wants to play {actual} - {actual_cell} for {board.next_move()}.")
                board = board.play(actual_cell.row, actual_cell.col)
            else:
                for row in range(6):
                    for col in range(row + 1):
                        if board.at(row, col) == 0:
                            board = board.play(row, col)
                            break
                    else:
                        continue
                    break


if __name__ == '__main__':
    unittest.main()
