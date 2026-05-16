import dataclasses
import random
import sys
from typing import Generator


@dataclasses.dataclass
class OutOfBoundsError(Exception):
    pass


@dataclasses.dataclass
class FilledCellError(Exception):
    pass


@dataclasses.dataclass
class GameOverError(Exception):
    pass


@dataclasses.dataclass
class GameInProgressError(Exception):
    pass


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


_AROUND_CHANGED_INDEXES_LIST = [
    _build_changed_indexes(row, col)
    for row in range(6)
    for col in range(row + 1)
]

_BOARD_DEFAULT_CELLS = tuple([0] * 21)
_BOARD_DEFAULT_OPEN = tuple(
    len(_around_direct(row, col))
    for row in range(6)
    for col in range(row + 1)
)


class Board:
    __slots__ = ('_cells', '_open', '_next_move', '_score', '_sparse_scoring')

    def __init__(self,
                 _cells: tuple[int, ...] = _BOARD_DEFAULT_CELLS,
                 _open: tuple[int, ...] = _BOARD_DEFAULT_OPEN,
                 _next_move: int = 1,
                 _score: int = 0,
                 _sparse_scoring: bool = False):
        self._cells = _cells
        self._open = _open
        self._next_move = _next_move
        self._score = _score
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
        try:
            if self._cells[play_index] != 0:
                raise FilledCellError
        except IndexError:
            raise OutOfBoundsError

        if self._next_move == 11:
            raise GameOverError

        # Create a new board
        old_cells = self._cells
        new_cells: tuple[int, ...] = old_cells[:play_index] + (self._next_move,) + old_cells[play_index + 1:]

        new_score = self._score
        if self._open[play_index] == 0:
            new_score += new_cells[play_index]

        changed_indexes: tuple[int, ...] = _AROUND_CHANGED_INDEXES_LIST[play_index]
        new_open: list[int] = list(self._open)
        for index in changed_indexes:
            new_open[index] -= 1
            if new_open[index] == 0:
                new_score += new_cells[index]

        new_next_move = -self._next_move if self._next_move > 0 else -self._next_move + 1
        return Board(new_cells, tuple(new_open), new_next_move, new_score, self._sparse_scoring)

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


def print_board(b: Board, out=sys.stdout):
    width = 6 * 9
    asc = 65
    for i in range(7):
        if i == 0:
            print(' ' * ((width - 5) // 2), end='', file=out)
            print('┌───┐', file=out)
            continue
        row = i - 1

        print(' ' * ((width - (i * 4 + 1)) // 2), end='', file=out)
        for j in range(i):
            col = j
            value = b.at(row, col)
            if 0 < value < 10:
                text = f' {value} '
            elif value == 10 or (0 > value > -10):
                text = f'{value} '
            elif value == -10:
                text = f'{value}'
            else:
                text = f' {chr(asc)} '
            asc += 1
            print(f'│{text}', end='', file=out)
        print('│', file=out)
        if i < 6:
            print(' ' * ((width - ((i + 1) * 4 + 1)) // 2), end='', file=out)
        else:
            print(' ' * ((width - (i * 4 + 1)) // 2), end='', file=out)
        for j in range(i + 1 if i < 6 else i):
            if i < 6:
                print('┌─┴─', end='', file=out)
            else:
                if j == 0:
                    print('└───', end='', file=out)
                else:
                    print('┴───', end='', file=out)
        if i < 6:
            print('┐', file=out)
        else:
            print('┘', file=out)
    print(file=out)


def _ascii_to_cell(asc: int) -> Cell:
    where = asc - 65
    if where == 0:
        return Cell(0, 0)
    if where <= 2:
        return Cell(1, where - 1)
    if where <= 5:
        return Cell(2, where - 3)
    if where <= 9:
        return Cell(3, where - 6)
    if where <= 14:
        return Cell(4, where - 10)
    if where <= 20:
        return Cell(5, where - 15)
    raise OutOfBoundsError


def _moves(b: Board) -> list[int]:
    asc = 65
    result = []
    for i in range(6):
        for j in range(i + 1):
            value = b.at(i, j)
            if value == 0:
                result.append(asc)
            asc += 1
    if len(result) == 1:
        return []
    return result


def ask_player(b: Board) -> Cell:
    # Read move:
    print('Enter your move (A-U):')
    pin = input()
    move = _ascii_to_cell(ord(pin[0]))
    return move


def random_move(b: Board) -> Cell:
    pm = _moves(b)
    if len(pm) == 0:
        raise GameOverError
    cell = _ascii_to_cell(random.choice(pm))
    return cell


def game_loop(player1, player2):
    board = Board()
    while not board.is_game_over():
        print_board(board)
        print(board.score())

        # move = ask_player()
        move = random_move(board)

        board = board.play(move.row, move.col)

    print_board(board)
    score = board.score()

    if score == 0:
        print('It was a tie.')
    elif score > 0:
        print('1st player won by', score, 'points!')
    else:
        print('2nd player won by', -score, 'points!')


def main():
    game_loop(ask_player, random_move)


if __name__ == '__main__':
    main()
