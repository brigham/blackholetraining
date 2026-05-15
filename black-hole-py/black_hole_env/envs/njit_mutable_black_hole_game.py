import dataclasses
from typing import Generator

import numpy as np
from numba import njit
from numpy.typing import NDArray

from black_hole_env.envs.black_hole_game import GameOverError, FilledCellError, OutOfBoundsError


@dataclasses.dataclass(frozen=True)
class Cell:
    row: int
    col: int


_INDEX_TO_ROW_COL = [
    (row, col)
    for row in range(6)
    for col in range(row + 1)
]


def _row_col_to_index(row: int, col: int) -> int:
    return row * (row + 1) // 2 + col


_ROW_COL_TO_INDEX = {
    (row, col): _row_col_to_index(row, col)
    for row in range(6)
    for col in range(row + 1)
}


def _gen_around(row: int, col: int) -> Generator[Cell]:
    if row - 1 >= 0:
        if col - 1 >= 0:
            yield Cell(row - 1, col - 1)
        if col <= row - 1:
            yield Cell(row - 1, col)

    if col - 1 >= 0:
        yield Cell(row, col - 1)

    if col + 1 <= row:
        yield Cell(row, col + 1)

    if row + 1 < 6:
        yield Cell(row + 1, col)
        if col + 1 <= row + 1:
            yield Cell(row + 1, col + 1)


_AROUND_LIST: tuple[tuple[int, ...], ...] = tuple(
    tuple(_row_col_to_index(cell.row, cell.col) for cell in _gen_around(row, col))
    for row in range(6)
    for col in range(row + 1)
)

_AROUND_MAP = {
    (row, col): list(_gen_around(row, col))
    for row in range(6)
    for col in range(row + 1)
}


def _build_changed_indexes(row, col) -> tuple[int, ...]:
    changed_indexes: list[int] = [index for index in _around_direct(row, col)]

    return tuple(changed_indexes)


def _around_direct(row: int, col: int) -> list[int]:
    index = _row_col_to_index(row, col)
    return _AROUND_LIST[index]


def _around(row: int, col: int) -> list[Cell]:
    return _AROUND_MAP[(row, col)]


_AROUND_CHANGED_INDEXES_LIST: list[tuple[int, ...]] = [
    _build_changed_indexes(row, col)
    for row in range(6)
    for col in range(row + 1)
]

_max_len = max(len(l) for l in _AROUND_CHANGED_INDEXES_LIST)
_padded_list = [list(l) + [-1] * (_max_len - len(l)) for l in _AROUND_CHANGED_INDEXES_LIST]
_AROUND_CHANGED_NPARRAY: NDArray[np.int8] = np.array(_padded_list, dtype=np.int8)

_BOARD_DEFAULT_CELLS = tuple([0] * 21)
_BOARD_DEFAULT_OPEN = tuple(
    len(_around_direct(row, col))
    for row in range(6)
    for col in range(row + 1)
)


@njit(cache=True)
def _play_direct(play_index: int, next_move: int, filled: int, cells: NDArray[np.int8], open_arr: NDArray[np.int8],
                 history: NDArray[np.int8], score: int, around_changed: NDArray[np.int8]) -> int:
    history[filled] = play_index
    cells[play_index] = next_move
    if open_arr[play_index] == 0:
        score += cells[play_index]
    changed_indexes = around_changed[play_index]
    for index in changed_indexes:
        if index == -1:
            break
        open_arr[index] -= 1
        if open_arr[index] == 0:
            score += cells[index]

    return score


@njit(cache=True)
def _undo_direct(play_index: int, cells: NDArray[np.int8], open_arr: NDArray[np.int8], score: int,
                 around_changed: NDArray[np.int8]) -> int:
    if open_arr[play_index] == 0:
        score -= cells[play_index]

    cells[play_index] = 0

    changed_indexes = around_changed[play_index]
    for index in changed_indexes:
        if index == -1:
            break
        open_arr[index] += 1
        if open_arr[index] == 1:
            score -= cells[index]
    return score

@njit
class Board:
    __slots__ = ('_cells', '_open', '_history', '_next_move', '_filled', '_score', '_sparse_scoring')

    def __init__(self, _sparse_scoring: bool = False):
        self._cells: NDArray[np.int8] = np.array(_BOARD_DEFAULT_CELLS)
        self._open: NDArray[np.int8] = np.array(_BOARD_DEFAULT_OPEN)
        self._history: NDArray[np.int8] = np.full(21, -1, dtype=np.int8)
        self._next_move = 1
        self._filled = 0
        self._score = 0
        self._sparse_scoring = _sparse_scoring

    @property
    def dangerous_cells(self):
        """This is an internal representation, so best not to rely on it if possible. Only for performance."""
        return self._cells

    def __repr__(self):
        return f"Board(cells={self._cells}, next_move={self._next_move}, score={self._score})"

    def next_move(self) -> int:
        if self.is_game_over():
            raise GameOverError

        return self._next_move

    def _is_valid(self, row: int, col: int) -> bool:
        return (0 <= row < len(self._cells)) and (0 <= col <= row)

    def play(self, row: int, col: int) -> 'Board':
        play_index = _ROW_COL_TO_INDEX[(row, col)]
        return self.play_direct(play_index)

    def play_direct(self, play_index: int) -> 'Board':
        cells = self._cells
        try:
            if cells[play_index] != 0:
                raise FilledCellError
        except IndexError:
            raise OutOfBoundsError

        if self._next_move == 11:
            raise GameOverError

        history = self._history
        open_arr = self._open

        self._score = _play_direct(play_index, self._next_move, self._filled, cells, open_arr, history, self._score,
                                   _AROUND_CHANGED_NPARRAY)
        self._filled += 1
        self._next_move = -self._next_move if self._next_move > 0 else -self._next_move + 1

        return self

    def undo(self) -> 'Board':
        if self._filled == 0:
            return self

        play_index: int = self._history[self._filled - 1]
        self._history[self._filled - 1] = -1
        self._filled -= 1

        self._score = _undo_direct(play_index, self._cells, self._open, self._score, _AROUND_CHANGED_NPARRAY)

        self._next_move = -(self._next_move - 1) if self._next_move > 0 else -self._next_move
        return self

    def at(self, row: int, col: int) -> int:
        at_index = _ROW_COL_TO_INDEX[(row, col)]
        return self.at_direct(at_index)

    def at_direct(self, at_index: int) -> int:
        try:
            return self._cells[at_index]
        except IndexError:
            raise OutOfBoundsError

    def is_game_over(self) -> bool:
        return self._next_move == 11

    def score(self) -> int:
        if self._sparse_scoring and self._next_move != 11:
            return 0

        return self._score
