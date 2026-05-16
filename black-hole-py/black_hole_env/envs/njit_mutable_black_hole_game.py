import dataclasses
from typing import Generator

import numpy as np
from numba import njit, int8, int64, boolean
from numba.experimental import jitclass
from numpy.typing import NDArray


@dataclasses.dataclass(frozen=True)
class Cell:
    row: int
    col: int


_INDEX_TO_ROW_COL = [
    (row, col)
    for row in range(6)
    for col in range(row + 1)
]

@njit(cache=True)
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

_BOARD_DEFAULT_CELLS_ARR: NDArray[np.int8] = np.array(_BOARD_DEFAULT_CELLS, dtype=np.int8)
_BOARD_DEFAULT_OPEN_ARR: NDArray[np.int8] = np.array(_BOARD_DEFAULT_OPEN, dtype=np.int8)


spec = [
    ('_cells', int8[:]),
    ('_open', int8[:]),
    ('_history', int8[:]),
    ('_next_move', int64),
    ('_filled', int64),
    ('_score', int64),
    ('_sparse_scoring', boolean)
]

@jitclass(spec)
class Board:
    def __init__(self, _sparse_scoring: bool = False):
        self._cells = _BOARD_DEFAULT_CELLS_ARR.copy()
        self._open = _BOARD_DEFAULT_OPEN_ARR.copy()
        self._history = np.full(21, -1, dtype=np.int8)
        self._next_move = 1
        self._filled = 0
        self._score = 0
        self._sparse_scoring = _sparse_scoring

    @property
    def dangerous_cells(self):
        """This is an internal representation, so best not to rely on it if possible. Only for performance."""
        return self._cells

    def next_move(self) -> int:
        if self.is_game_over():
            raise ValueError("GameOverError")

        return self._next_move

    def _is_valid(self, row: int, col: int) -> bool:
        return (0 <= row < len(self._cells)) and (0 <= col <= row)

    def play(self, row: int, col: int) -> 'Board':
        play_index = _row_col_to_index(row, col)
        return self.play_direct(play_index)

    def play_direct(self, play_index: int) -> 'Board':
        cells = self._cells
        if play_index < 0 or play_index >= len(cells):
            raise ValueError("OutOfBoundsError")
        if cells[play_index] != 0:
            raise ValueError("FilledCellError")

        if self._next_move == 11:
            raise ValueError("GameOverError")

        history = self._history
        open_arr = self._open

        history[self._filled] = play_index
        cells[play_index] = self._next_move
        if open_arr[play_index] == 0:
            self._score += cells[play_index]
        changed_indexes = _AROUND_CHANGED_NPARRAY[play_index]
        for index in changed_indexes:
            if index == -1:
                break
            open_arr[index] -= 1
            if open_arr[index] == 0:
                self._score += cells[index]

        self._filled += 1
        self._next_move = -self._next_move if self._next_move > 0 else -self._next_move + 1

        return self

    def undo(self) -> 'Board':
        if self._filled == 0:
            return self

        play_index: int = self._history[self._filled - 1]
        self._history[self._filled - 1] = -1
        self._filled -= 1

        if self._open[play_index] == 0:
            self._score -= self._cells[play_index]

        self._cells[play_index] = 0

        changed_indexes = _AROUND_CHANGED_NPARRAY[play_index]
        for index in changed_indexes:
            if index == -1:
                break
            self._open[index] += 1
            if self._open[index] == 1:
                self._score -= self._cells[index]

        self._next_move = -(self._next_move - 1) if self._next_move > 0 else -self._next_move
        return self

    def at(self, row: int, col: int) -> int:
        at_index = _row_col_to_index(row, col)
        return self.at_direct(at_index)

    def at_direct(self, at_index: int) -> int:
        if at_index < 0 or at_index >= len(self._cells):
            raise ValueError("OutOfBoundsError")
        return self._cells[at_index]

    def is_game_over(self) -> bool:
        return self._next_move == 11

    def score(self) -> int:
        if self._sparse_scoring and self._next_move != 11:
            return 0

        return self._score
