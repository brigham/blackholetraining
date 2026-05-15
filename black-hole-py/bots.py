import dataclasses
import random
from typing import Generator, Tuple, Callable

from black_hole_env.envs.black_hole_game import Board, Cell
from black_hole_env.wrappers.augmentation_wrapper import ijk_to_row_col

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


@dataclasses.dataclass
class MinMaxNode:
    detail: str
    type: str
    children: list["MinMaxNode"]


IMPOSSIBLE_SCORE = 100  # All possible pieces only add up to 55


def maxmin(board: Board, alpha: int = -IMPOSSIBLE_SCORE * 5, beta: int = IMPOSSIBLE_SCORE * 5,
           scorer: Callable[[int], int] = None,
           shuffle=True) -> Tuple[int, int]:
    if board.is_game_over():
        return -1, board.score() if not scorer else scorer(board.score())

    inner_cells = board.dangerous_cells
    remaining_cells = [i for i in range(21) if inner_cells[i] == 0]
    if shuffle:
        random.shuffle(remaining_cells)

    best: Tuple[int, int] = (-1, -IMPOSSIBLE_SCORE)
    for attempt in remaining_cells:
        hypothetical = board.play_direct(attempt)
        min_score = minmax(hypothetical, alpha=alpha, beta=beta, scorer=scorer, shuffle=shuffle)[1]
        if min_score > best[1]:
            best = (attempt, min_score)
            alpha = max(alpha, min_score)
            if beta <= alpha:
                break

    return best


def minmax(board: Board, alpha: int = -IMPOSSIBLE_SCORE * 5, beta: int = IMPOSSIBLE_SCORE * 5,
           scorer: Callable[[int], int] = None,
           shuffle=True) -> Tuple[
    int, int]:
    if board.is_game_over():
        return -1, board.score() if not scorer else scorer(board.score())

    inner_cells = board.dangerous_cells
    remaining_cells = [i for i in range(21) if inner_cells[i] == 0]
    if shuffle:
        random.shuffle(remaining_cells)

    best: Tuple[int, int] = (-1, IMPOSSIBLE_SCORE)
    for attempt in remaining_cells:
        hypothetical = board.play_direct(attempt)
        max_score = maxmin(hypothetical, alpha=alpha, beta=beta, scorer=scorer, shuffle=shuffle)[1]
        if max_score < best[1]:
            best = (attempt, max_score)
            beta = min(beta, max_score)
            if beta <= alpha:
                break

    return best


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


def _win_or_loss(score: int) -> int:
    if score > 0:
        return 1
    elif score < 0:
        return -1
    else:
        return 0


class FairAndBalancedEdgeHuggerBot:
    """Hugs the leftmost edge, then minmax to wins or losses when there are six spots left."""

    def get_opponent_action(self, obs, env, board: Board) -> int:
        if board.next_move() in {8, 9, 10}:
            return maxmin(board, scorer=_win_or_loss)[0]
        elif board.next_move() in {-8, -9, -10}:
            return minmax(board, scorer=_win_or_loss)[0]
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
            return maxmin(board, scorer=_win_or_loss)[0]
        elif board.next_move() in {-6, -7, -8, -9, -10}:
            return minmax(board, scorer=_win_or_loss)[0]
        for i, j, k in hug_left():
            row, col = ijk_to_row_col(i, j, k)
            if board.at(row, col) == 0:
                return _CELLS[Cell(row, col)]
        return env.action_space.sample()
