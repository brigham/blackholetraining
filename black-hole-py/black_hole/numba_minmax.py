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
@njit
def _maxmin(mode: int,
            data: board_type,
            alpha: int,
            beta: int,
            scorer_type: int,
            shuffle: bool):
    if board_is_game_over(data):
        score = board_score(data)
        if scorer_type == 1:
            score = win_or_loss(score)
        return np.int64(-1), np.int64(score)

    cells = data[0]
    remaining_cells = np.empty(21, dtype=np.int8)
    count = 0
    for i in range(21):
        if cells[i] == 0:
            remaining_cells[count] = i
            count += 1

    if shuffle:
        for i in range(count - 1, 0, -1):
            j = np.random.randint(0, i + 1)
            temp = remaining_cells[i]
            remaining_cells[i] = remaining_cells[j]
            remaining_cells[j] = temp

    if mode == MODE_MAX_MIN:
        best_attempt = np.int64(-1)
        best_val = np.int64(-IMPOSSIBLE_SCORE)
        for idx in range(count):
            attempt = np.int64(remaining_cells[idx])
            status = board_play_direct(data, attempt)
            assert status == 0
            min_score = _maxmin(MODE_MIN_MAX, data, alpha, beta, scorer_type, shuffle)[1]
            board_undo(data)
            
            if min_score > best_val:
                best_val = min_score
                best_attempt = attempt
                alpha = max(alpha, min_score)
                if beta <= alpha:
                    break
        return best_attempt, best_val
    else:
        best_attempt = np.int64(-1)
        best_val = np.int64(IMPOSSIBLE_SCORE)
        for idx in range(count):
            attempt = np.int64(remaining_cells[idx])
            status = board_play_direct(data, attempt)
            assert status == 0
            max_score = _maxmin(MODE_MAX_MIN, data, alpha, beta, scorer_type, shuffle)[1]
            board_undo(data)
            
            if max_score < best_val:
                best_val = max_score
                best_attempt = attempt
                beta = min(beta, max_score)
                if beta <= alpha:
                    break
        return best_attempt, best_val


def maxmin(board: Board,
           scorer: Optional[Callable[[int], int]] = None,
           shuffle=True) -> Tuple[int, int]:
    scorer_type = 0
    if scorer is not None:
        scorer_type = 1
    result = _maxmin(MODE_MAX_MIN, board.data, alpha=-IMPOSSIBLE_SCORE - 1, beta=IMPOSSIBLE_SCORE + 1, scorer_type=scorer_type, shuffle=shuffle)
    return result


def minmax(board: Board,
           scorer: Optional[Callable[[int], int]] = None,
           shuffle=True) -> Tuple[int, int]:
    scorer_type = 0
    if scorer is not None:
        scorer_type = 1
    result = _maxmin(MODE_MIN_MAX, board.data, alpha=-IMPOSSIBLE_SCORE - 1, beta=IMPOSSIBLE_SCORE + 1, scorer_type=scorer_type, shuffle=shuffle)
    return result


