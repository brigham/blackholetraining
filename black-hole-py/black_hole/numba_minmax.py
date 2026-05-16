from typing import Tuple, Callable, Optional

import numba as nb
import numpy as np
from black_hole_env.envs.mutable_black_hole_game import Board, board_is_game_over, board_score, board_play_direct, \
    board_undo, board_type
from numba import njit
import numba.core.types.function_type as ft
from numba.core.types import Omitted

IMPOSSIBLE_SCORE = 100  # All possible pieces only add up to 55


@njit(nb.int64(nb.int64), cache=True)
def win_or_loss(score: int) -> int:
    if score > 0:
        return 1
    elif score < 0:
        return -1
    else:
        return 0


MODE_MAX_MIN = 0
MODE_MIN_MAX = 1


# Mode is 0 for maxmin, 1 for minmax.
# @njit(nb.typeof((1, 1))(nb.int64, board_type, nb.int64, nb.int64, ft.FunctionType(nb.int64(nb.int64)), nb.boolean), cache=True)
@njit(cache=True)
def _maxmin(mode: int,
            data: board_type,
            alpha: int,
            beta: int,
            scorer: Optional[Callable[[int], int]],
            shuffle) -> Tuple[int, int]:
    if board_is_game_over(data):
        return -1, board_score(data) if scorer is None else scorer(board_score(data))

    inner_cells = data[0]
    remaining_cells = np.where(inner_cells == 0)[0]  # [i for i in range(21) if inner_cells[i] == 0]
    if shuffle:
        np.random.shuffle(remaining_cells)

    if mode == MODE_MAX_MIN:
        best: Tuple[int, int] = (-1, -IMPOSSIBLE_SCORE)
        for attempt in remaining_cells:
            res = board_play_direct(data, attempt)
            try:
                min_score = _maxmin(MODE_MIN_MAX, data, alpha=alpha, beta=beta, scorer=scorer, shuffle=shuffle)[1]
            finally:
                res = board_undo(data)
            if min_score > best[1]:
                best = (attempt, min_score)
                alpha = max(alpha, min_score)
                if beta <= alpha:
                    break
        return best
    else:
        best: Tuple[int, int] = (-1, IMPOSSIBLE_SCORE)
        for attempt in remaining_cells:
            res = board_play_direct(data, attempt)
            try:
                max_score = _maxmin(MODE_MAX_MIN, data, alpha=alpha, beta=beta, scorer=scorer, shuffle=shuffle)[1]
            finally:
                res = board_undo(data)
            if max_score < best[1]:
                best = (attempt, max_score)
                beta = min(beta, max_score)
                if beta <= alpha:
                    break
        return best


def maxmin(board: Board,
           scorer: Optional[Callable[[int], int]] = None,
           shuffle=True) -> Tuple[int, int]:
    result = _maxmin(MODE_MAX_MIN, board.data, alpha=-IMPOSSIBLE_SCORE - 1, beta=IMPOSSIBLE_SCORE + 1, scorer=scorer, shuffle=shuffle)
    return result



def minmax(board: Board,
           scorer: Optional[Callable[[int], int]] = None,
           shuffle=True) -> Tuple[int, int]:
    result = _maxmin(MODE_MIN_MAX, board.data, alpha=-IMPOSSIBLE_SCORE - 1, beta=IMPOSSIBLE_SCORE + 1, scorer=scorer, shuffle=shuffle)
    return result

