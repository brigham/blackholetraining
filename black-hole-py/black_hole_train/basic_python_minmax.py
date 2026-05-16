import random
from typing import Tuple, Callable

from black_hole_env.envs.mutable_black_hole_game import Board

IMPOSSIBLE_SCORE = 100  # All possible pieces only add up to 55

def win_or_loss(score: int) -> int:
    if score > 0:
        return 1
    elif score < 0:
        return -1
    else:
        return 0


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
        try:
            min_score = minmax(hypothetical, alpha=alpha, beta=beta, scorer=scorer, shuffle=shuffle)[1]
        finally:
            board = hypothetical.undo()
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
        try:
            max_score = maxmin(hypothetical, alpha=alpha, beta=beta, scorer=scorer, shuffle=shuffle)[1]
        finally:
            board = hypothetical.undo()
        if max_score < best[1]:
            best = (attempt, max_score)
            beta = min(beta, max_score)
            if beta <= alpha:
                break

    return best
