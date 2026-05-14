from typing import Generator, Any, Tuple

from black_hole_env.envs.black_hole_game import Board, Cell
from black_hole_env.wrappers.augmentation_wrapper import ijk_to_row_col

_ALL_CELLS = [
    Cell(row, col)
    for row in range(6)
    for col in range(row + 1)
]

_CELLS = {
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
    i, j, k = 0, 5, 0
    imax = 5
    while imax >= 0:
        i, j, k = 0, imax, 5 - imax
        while i <= imax:
            yield i, j, k
            i += 1
            j -= 1
        imax -= 1


def maxmin(board: Board) -> Tuple[Cell, int]:
    remaining_cells = [i for i in range(len(_ALL_CELLS))
                       if board.at(_ALL_CELLS[i].row, _ALL_CELLS[i].col) == 0]
    if len(remaining_cells) == 2:
        # Base case
        scores = []
        for i in remaining_cells:
            cell = _ALL_CELLS[i]
            scores.append((cell, board.play(cell.row, cell.col).score()))
        return max(scores, key=lambda x: x[1])

    hypotheticals: list[Tuple[Cell, int]] = []
    for attempt in remaining_cells:
        cell = _ALL_CELLS[attempt]
        hypothetical = board.play(cell.row, cell.col)
        hypotheticals.append((cell, minmax(hypothetical)[1]))
    return max(hypotheticals, key=lambda x: x[1])


def minmax(board: Board) -> Tuple[Cell, int]:
    remaining_cells = [i for i in range(len(_ALL_CELLS))
                       if board.at(_ALL_CELLS[i].row, _ALL_CELLS[i].col) == 0]
    if len(remaining_cells) == 2:
        # Base case
        scores = []
        for i in remaining_cells:
            cell = _ALL_CELLS[i]
            scores.append((cell, board.play(cell.row, cell.col).score()))
        return min(scores, key=lambda x: x[1])

    hypotheticals: list[Tuple[Cell, int]] = []
    for attempt in remaining_cells:
        cell = _ALL_CELLS[attempt]
        hypothetical = board.play(cell.row, cell.col)
        hypotheticals.append((cell, maxmin(hypothetical)[1]))
    return min(hypotheticals, key=lambda x: x[1])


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
            return _CELLS[maxmin(board)[0]]
        elif board.next_move() == -10:
            return _CELLS[minmax(board)[0]]
        for i, j, k in hug_left():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()

class EvenSmarterEdgeHuggerBot:
    """Spirals around the edge, then minmax when there are two or three spots left."""
    def get_opponent_action(self, obs, env, board: Board) -> int:
        if board.next_move() in {8, 9, 10}:
            return _CELLS[maxmin(board)[0]]
        elif board.next_move() in {-8, -9, -10}:
            return _CELLS[minmax(board)[0]]
        for i, j, k in hug_left():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()
