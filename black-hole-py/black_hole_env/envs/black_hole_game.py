import dataclasses
import random
import sys
from functools import cached_property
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


def _around(row: int, col: int) -> Generator[Cell]:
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


_AROUND_MAP = {
    (row, col): list(_around(row, col))
    for row in range(6)
    for col in range(row + 1)
}

def _build_changed_rows(row, col) -> tuple[tuple[int, ...], ...]:
    changed_rows: list[list[int]] = [[], [], [], [], [], []]

    for cell in around(row, col):
        changed_rows[cell.row].append(cell.col)

    return tuple(tuple(x) for x in changed_rows)

def around(row: int, col: int) -> list[Cell]:
    return _AROUND_MAP[(row, col)]


_AROUND_CHANGED_ROWS_MAP = {
    (row, col): _build_changed_rows(row, col)
    for row in range(6)
    for col in range(row + 1)
}


_BOARD_DEFAULT_CELLS = tuple([
    tuple(i * [0]) for i in range(1, 7)
])
_BOARD_DEFAULT_OPEN = tuple([
    tuple(len(around(row, col)) for col in range(row + 1)) for row in range(6)
])


class Board:
    __slots__ = ('_cells', '_open', '_next_move', '_score', '_sparse_scoring')

    def __init__(self,
                 _cells: tuple[tuple[int, ...], ...] = _BOARD_DEFAULT_CELLS,
                 _open: tuple[tuple[int, ...], ...] = _BOARD_DEFAULT_OPEN,
                 _next_move: int = 1,
                 _score: int = 0,
                 _sparse_scoring: bool = False):
        self._cells = _cells
        self._open = _open
        self._next_move = _next_move
        self._score = _score
        self._sparse_scoring = _sparse_scoring

    def __repr__(self):
        return f"Board(cells={self._cells}, next_move={self._next_move}, score={self._score})"

    def next_move(self) -> int:
        if self.is_game_over():
            raise GameOverError

        return self._next_move

    def _is_valid(self, row: int, col: int) -> bool:
        return (0 <= row < len(self._cells)) and (0 <= col <= row)

    def play(self, row: int, col: int) -> 'Board':
        try:
            if self._cells[row][col] != 0:
                raise FilledCellError
        except IndexError:
            raise OutOfBoundsError

        if self._next_move == 11:
            raise GameOverError

        # Create a new board
        new_cells: list[tuple[int, ...]] = [(), (), (), (), (), ()]
        for i in range(6): # range(len(self._cells)):
            if i == row:
                new_cells_row = list(self._cells[i])
                new_cells_row[col] = self._next_move
                new_cells[i] = tuple(new_cells_row)
            else:
                new_cells[i] = self._cells[i]

        # new_cells: tuple[tuple[int, ...], ...] = tuple(
        #     row_tup if i != row else tuple(v if j != col else self.next_move() for j, v in enumerate(row_tup))
        #     for i, row_tup in enumerate(self._cells)
        # )

        changed_rows: tuple[tuple[int, ...], ...] = _AROUND_CHANGED_ROWS_MAP[(row, col)]
        new_open: list[tuple[int, ...]] = [(), (), (), (), (), ()]
        new_score = self._score
        if self._open[row][col] == 0:
            new_score += new_cells[row][col]

        for row in range(6):
            if not changed_rows[row]:
                new_open[row] = self._open[row]
            else:
                new_open_row = list(self._open[row])
                for col in changed_rows[row]:
                    new_open_row[col] -= 1
                    if new_open_row[col] == 0:
                        new_score += new_cells[row][col]
                new_open[row] = tuple(new_open_row)

        new_next_move = -self._next_move if self._next_move > 0 else -self._next_move + 1
        return Board(tuple(new_cells), tuple(new_open), new_next_move, new_score, self._sparse_scoring)
        # return Board(_cells=tuple(new_cells), _open=tuple(new_open), _next_move=new_next_move, _score=new_score, _sparse_scoring=self._sparse_scoring)

    def at(self, row: int, col: int) -> int:
        try:
            return self._cells[row][col]
        except IndexError:
            raise OutOfBoundsError

    def is_game_over(self) -> bool:
        return self._next_move == 11

    @cached_property
    def _locked_in_score(self):
        """Returns score for all cells that are "locked-in": they have no empty neighbors."""
        score = 0
        for i in range(len(self._cells)):
            for j in range(i + 1):
                if self._cells[i][j] == 0:
                    continue
                score += self._cells[i][j]
                for cell in around(i, j):
                    if self._cells[cell.row][cell.col] == 0:
                        score -= self._cells[i][j]
                        break
        return score

    def score(self) -> int:
        if self._sparse_scoring and self._next_move != 11:
            return 0

        if not self._sparse_scoring:
            return self._score

        # Identify the unfilled cell
        row = -1
        col = -1

        for i in range(len(self._cells)):
            for j in range(i + 1):
                if self._cells[i][j] == 0:
                    row = i
                    col = j
                    break
            else:
                continue
            break

        if row == -1:
            raise Exception("no unfilled cell")

        score = 0
        for cell in around(row, col):
            score -= self._cells[cell.row][cell.col]

        return score


#            ┌───┐
#            │XXX│
#          ┌─┴─┬─┴─┐
#          │YYY│ZZZ│
#        |AAA|BBB|CCC|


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


def ask_player() -> Cell:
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


def main():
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


if __name__ == '__main__':
    main()
