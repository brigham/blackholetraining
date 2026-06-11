import dataclasses
from typing import Generator

import numpy as np
from numba import njit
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

import numba

board_type = numba.types.Tuple((
    numba.types.Array(numba.int8, 1, 'C'),  # cells
    numba.types.Array(numba.int8, 1, 'C'),  # open_arr
    numba.types.Array(numba.int8, 1, 'C'),  # history
    numba.types.Array(numba.int64, 1, 'C'),  # state: [next_move, filled, score]
    numba.boolean  # sparse_scoring
))


@njit(cache=True)
def new_board_data(_sparse_scoring: bool = False):
    return (
        _BOARD_DEFAULT_CELLS_ARR.copy(),
        _BOARD_DEFAULT_OPEN_ARR.copy(),
        np.full(21, -1, dtype=np.int8),
        np.array([1, 0, 0], dtype=np.int64),
        _sparse_scoring
    )


@njit(cache=True)
def board_next_move(data) -> int:
    state = data[3]
    next_move = state[0]
    if next_move == 11:
        return -3  # ValueError("GameOverError")
    return next_move


@njit(cache=True)
def board_is_game_over(data) -> bool:
    state = data[3]
    return state[0] == 11


@njit(cache=True)
def board_score(data) -> int:
    state = data[3]
    sparse_scoring = data[4]
    next_move = state[0]
    score = state[2]

    if sparse_scoring and next_move != 11:
        return 0

    return score


@njit(cache=True)
def _play_direct_jit(cells: NDArray[np.int8], open_arr: NDArray[np.int8], history: NDArray[np.int8],
                     state: NDArray[np.int64], play_index: int, around_changed_nparray: NDArray[np.int8]) -> int:
    next_move = state[0]
    filled = state[1]
    score = state[2]

    if play_index < 0 or play_index >= len(cells):
        return -100  # OutOfBoundsError
    if cells[play_index] != 0:
        return -101  # FilledCellError

    if next_move == 11:
        return -102  # GameOverError

    history[filled] = play_index
    cells[play_index] = next_move
    if open_arr[play_index] == 0:
        score += cells[play_index]

    changed_indexes = around_changed_nparray[play_index]
    for index in changed_indexes:
        if index == -1:
            break
        open_arr[index] -= 1
        if open_arr[index] == 0:
            score += cells[index]

    filled += 1
    next_move = -next_move if next_move > 0 else -next_move + 1

    state[0] = next_move
    state[1] = filled
    state[2] = score

    return 0


@njit(cache=True)
def board_play_direct(data, play_index: int) -> int:
    cells = data[0]
    open_arr = data[1]
    history = data[2]
    state = data[3]
    return _play_direct_jit(cells, open_arr, history, state, play_index, _AROUND_CHANGED_NPARRAY)


@njit(cache=True)
def _undo_jit(cells: NDArray[np.int8], open_arr: NDArray[np.int8], history: NDArray[np.int8], state: NDArray[np.int64],
              around_changed_nparray: NDArray[np.int8]):
    next_move = state[0]
    filled = state[1]
    score = state[2]

    if filled == 0:
        return

    play_index = history[filled - 1]
    history[filled - 1] = -1
    filled -= 1

    if open_arr[play_index] == 0:
        score -= cells[play_index]

    cells[play_index] = 0

    changed_indexes = around_changed_nparray[play_index]
    for index in changed_indexes:
        if index == -1:
            break
        open_arr[index] += 1
        if open_arr[index] == 1:
            score -= cells[index]

    next_move = -(next_move - 1) if next_move > 0 else -next_move

    state[0] = next_move
    state[1] = filled
    state[2] = score


@njit(cache=True)
def board_undo(data):
    cells = data[0]
    open_arr = data[1]
    history = data[2]
    state = data[3]
    _undo_jit(cells, open_arr, history, state, _AROUND_CHANGED_NPARRAY)


@njit(cache=True)
def board_at_direct(data, at_index: int) -> int:
    cells = data[0]
    if at_index < 0 or at_index >= len(cells):
        return -100  # OutOfBoundsError
    return cells[at_index]


class Board:
    __slots__ = ('_data',)

    def __init__(self, _sparse_scoring: bool = False, _data=None):
        if _data is not None:
            self._data = _data
        else:
            self._data = new_board_data(_sparse_scoring)

    @property
    def data(self):
        return self._data

    @property
    def _cells(self):
        return self._data[0]

    @property
    def _open(self):
        return self._data[1]

    @property
    def dangerous_cells(self):
        """This is an internal representation, so best not to rely on it if possible. Only for performance."""
        return self._data[0]

    @property
    def open_counts(self):
        """Per-cell count of empty neighbors. Zero means the cell is safe (locked in)."""
        return self._data[1]

    @property
    def banked_score(self) -> int:
        """Raw incremental score regardless of sparse_scoring flag."""
        return self._data[3][2]

    @property
    def next_move_value(self) -> int:
        return self._data[3][0]

    @property
    def filled(self) -> int:
        return self._data[3][1]

    def next_move(self) -> int:
        res = board_next_move(self._data)
        if res == -102:
            raise ValueError("GameOverError")
        return res

    def _is_valid(self, row: int, col: int) -> bool:
        return (0 <= row < len(self._cells[0])) and (0 <= col <= row)

    def play(self, row: int, col: int) -> 'Board':
        play_index = _row_col_to_index(row, col)
        return self.play_direct(play_index)

    def play_direct(self, play_index: int) -> 'Board':
        res = board_play_direct(self._data, play_index)
        if res == -100:
            raise ValueError("OutOfBoundsError")
        elif res == -101:
            raise ValueError("FilledCellError")
        elif res == -102:
            raise ValueError("GameOverError")
        return self

    def undo(self) -> 'Board':
        board_undo(self._data)
        return self

    def at(self, row: int, col: int) -> int:
        at_index = _row_col_to_index(row, col)
        return self.at_direct(at_index)

    def at_direct(self, at_index: int) -> int:
        res = board_at_direct(self._data, at_index)
        if res == -100:
            raise ValueError("OutOfBoundsError")
        return res

    def is_game_over(self) -> bool:
        return board_is_game_over(self._data)

    def score(self) -> int:
        return board_score(self._data)
