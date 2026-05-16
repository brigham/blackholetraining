import random
from typing import Generator

from black_hole_env.envs.black_hole_game import ask_player
from black_hole_env.envs.black_hole_plane_env import game_loop
from black_hole_env.envs.mutable_black_hole_game import Board, Cell
from black_hole_env.wrappers.augmentation_wrapper import ijk_to_row_col

from black_hole_train.minmax import maxmin, minmax, win_or_loss

_ALL_CELLS = [
    Cell(row, col)
    for row in range(6)
    for col in range(row + 1)
]

_CELLS: dict[Cell, int] = {
    c: i for i, c in enumerate(_ALL_CELLS)
}


def spiral() -> Generator[tuple[int, int, int], None, None]:
    """Loops around the triangle using (i, j, k) notation starting at bottom left corner."""
    i, j, k = 0, 5, 0
    imax = 5
    imin = 0
    kmin = 1
    while imax > imin:
        while i < imax:
            yield i, j, k
            i += 1
            j -= 1
        imax -= 2
        while i > imin:
            yield i, j, k
            i -= 1
            k += 1
        imin += 1
        while k > kmin:
            yield i, j, k
            j += 1
            k -= 1
        kmin += 1
    yield i, j, k


def hug_left() -> Generator[tuple[int, int, int], None, None]:
    """Picks the closest spot to the leftmost edge."""
    imax = 5
    while imax >= 0:
        i, j, k = 0, imax, 5 - imax
        while i <= imax:
            yield i, j, k
            i += 1
            j -= 1
        imax -= 1


IMPOSSIBLE_SCORE = 100  # All possible pieces only add up to 55


class EdgeHuggerBot:
    """Spirals around the edge, taking the next open spot."""

    def get_opponent_action(self, obs, env, board: Board) -> int:
        for i, j, k in spiral():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()


class SmartEdgeHuggerBot:
    """Spirals around the edge, then minmax when there are two or three spots left."""

    def get_opponent_action(self, obs, env, board: Board) -> int:
        if board.next_move() == 10:
            # Enable legacy shuffle behavior.
            return maxmin(board, shuffle=False)[0]
        elif board.next_move() == -10:
            # Enable legacy shuffle behavior.
            return minmax(board, shuffle=False)[0]
        for i, j, k in hug_left():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()


class EvenSmarterEdgeHuggerBot:
    """Hugs the leftmost edge, then minmax when there are six spots left."""

    def get_opponent_action(self, obs, env, board: Board) -> int:
        if board.next_move() in {8, 9, 10}:
            return maxmin(board)[0]
        elif board.next_move() in {-8, -9, -10}:
            return minmax(board)[0]
        for i, j, k in hug_left():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()


class FairAndBalancedEdgeHuggerBot:
    """Hugs the leftmost edge, then minmax to wins or losses when there are six spots left."""

    def get_opponent_action(self, obs, env, board: Board) -> int:
        if board.next_move() in {8, 9, 10}:
            return maxmin(board, scorer=win_or_loss)[0]
        elif board.next_move() in {-8, -9, -10}:
            return minmax(board, scorer=win_or_loss)[0]
        for i, j, k in hug_left():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()


class DeeperEdgeHuggerBot:
    """Same as FairAndBalancedEdgeHuggerBot, but start minmax earlier."""

    def get_opponent_action(self, obs, env, board: Board) -> int:
        if board.next_move() in {7, 8, 9, 10}:
            return maxmin(board)[0]
        elif board.next_move() in {-7, -8, -9, -10}:
            return minmax(board)[0]
        for i, j, k in hug_left():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()


class MuchDeeperEdgeHuggerBot:
    """Same as DeeperEdgeHuggerBot, but start minmax earlier and only cares about wins/losses."""

    def get_opponent_action(self, obs, env, board: Board) -> int:
        if board.next_move() in {6, 7, 8, 9, 10}:
            return maxmin(board, scorer=win_or_loss)[0]
        elif board.next_move() in {-6, -7, -8, -9, -10}:
            return minmax(board, scorer=win_or_loss)[0]
        for i, j, k in hug_left():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()


class TwoLevelsDeeperEdgeHuggerBot:
    """Same as MuchDeeperEdgeHuggerBot, but start minmax earlier and only cares about wins/losses."""

    def get_opponent_action(self, obs, env, board: Board) -> int:
        if board.next_move() in {4, 5, 6, 7, 8, 9, 10}:
            action, expected_score = maxmin(board, scorer=win_or_loss)
            return action
        elif board.next_move() in {-4, -5, -6, -7, -8, -9, -10}:
            action, expected_score = minmax(board, scorer=win_or_loss)
            return action
        for i, j, k in hug_left():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()


class PyramidBot:
    """Tries to draw a pyramid in the top part of the board."""

    def get_opponent_action(selfself, obs, env, board: Board) -> int:
        if board.next_move() in {8, 9, 10}:
            action, expected_score = maxmin(board, scorer=win_or_loss)
            return action
        elif board.next_move() in {-8, -9, -10}:
            action, expected_score = minmax(board, scorer=win_or_loss)
            return action
        spots = list(range(10))
        random.shuffle(spots)
        for spot in spots:
            if board.at_direct(spot) == 0:
                return spot

        for spot in range(10, 21):
            if board.at_direct(spot) == 0:
                return spot

        return env.action_space.sample()


def ask_player3(_, __, board) -> int:
    # Read move:
    print('Enter your move (A-U):')
    pin = input()
    move = ord(pin[0].upper()) - 65
    return move


def main():
    bot = TwoLevelsDeeperEdgeHuggerBot()
    game_loop(ask_player3, bot.get_opponent_action)


if __name__ == '__main__':
    main()
