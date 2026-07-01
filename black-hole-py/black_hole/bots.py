import functools
import random
import sys
from pathlib import Path
from typing import Generator, Callable, Any, Optional

from black_hole.minmax import maxmin, minmax, win_or_loss
from black_hole.opening_book import get_opening_book
from black_hole_env.envs.black_hole_plane_env import game_loop
from black_hole_env.envs.mutable_black_hole_game import Board, Cell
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


IMPOSSIBLE_SCORE = 100  # All possible pieces only add up to 55


class ParameterizableBot:
    """A bot that can be parameterized with an initial algorithm, starting depth, and scorer."""

    def __init__(self, initial_algorithm: str = "hug_left", starting_depth: int = 100,
                 scorer: Optional[Callable[[int], int]] = None, shuffle: bool = True,
                 use_opening_book: bool = True,
                 book_path: Optional[str | Path] = None,
                 max_search_depth: int = 10):
        self.initial_algorithm = initial_algorithm
        self.starting_depth = starting_depth
        self.scorer = scorer
        self.shuffle = shuffle
        self.use_opening_book = use_opening_book
        self.book_path = book_path
        self.max_search_depth = max_search_depth

    def get_opponent_action(self, obs, env, board: Board) -> int:
        next_move = board.next_move()
        if abs(next_move) >= self.starting_depth:
            if self.use_opening_book:
                book = get_opening_book(self.book_path, ply=board.filled)
                if book is not None:
                    move = book.choose_move(
                        board,
                        scorer=self.scorer,
                        shuffle=self.shuffle,
                    )
                    if move is not None:
                        return move
            
            # Only run minimax search if the remaining empty cells are within the safe depth cap
            empties = 21 - board.filled
            if empties <= self.max_search_depth:
                if next_move > 0:
                    return maxmin(board, scorer=self.scorer, shuffle=self.shuffle)[0]
                else:
                    return minmax(board, scorer=self.scorer, shuffle=self.shuffle)[0]

        return self.get_initial_action(obs, env, board)

    def get_initial_action(self, obs, env, board: Board) -> int:
        if self.initial_algorithm == "spiral":
            for i, j, k in spiral():
                row, col = ijk_to_row_col(i, j, k)
                if board.at(row, col) == 0:
                    return _CELLS[Cell(row, col)]
        elif self.initial_algorithm == "hug_left":
            for i, j, k in hug_left():
                row, col = ijk_to_row_col(i, j, k)
                if board.at(row, col) == 0:
                    return _CELLS[Cell(row, col)]
        elif self.initial_algorithm == "pyramid":
            spots = list(range(10))
            random.shuffle(spots)
            for spot in spots:
                if board.at_direct(spot) == 0:
                    return spot
            for spot in range(10, 21):
                if board.at_direct(spot) == 0:
                    return spot
        else:
            raise ValueError(f"Unknown initial_algorithm: {self.initial_algorithm}")

        return env.action_space.sample()


class EdgeHuggerBot(ParameterizableBot):
    """Spirals around the edge, taking the next open spot."""

    def __init__(self, **kwargs):
        params = dict(initial_algorithm="spiral", starting_depth=100)
        params.update(kwargs)
        super().__init__(**params)


class SmartEdgeHuggerBot(ParameterizableBot):
    """Spirals around the edge, then minmax when there are two or three spots left."""

    def __init__(self, **kwargs):
        params = dict(initial_algorithm="hug_left", starting_depth=10, shuffle=False)
        params.update(kwargs)
        super().__init__(**params)


class EvenSmarterEdgeHuggerBot(ParameterizableBot):
    """Hugs the leftmost edge, then minmax when there are six spots left."""

    def __init__(self, **kwargs):
        params = dict(initial_algorithm="hug_left", starting_depth=8)
        params.update(kwargs)
        super().__init__(**params)


class FairAndBalancedEdgeHuggerBot(ParameterizableBot):
    """Hugs the leftmost edge, then minmax to wins or losses when there are six spots left."""

    def __init__(self, **kwargs):
        params = dict(initial_algorithm="hug_left", starting_depth=8, scorer=win_or_loss)
        params.update(kwargs)
        super().__init__(**params)


class DeeperEdgeHuggerBot(ParameterizableBot):
    """Same as FairAndBalancedEdgeHuggerBot, but start minmax earlier."""

    def __init__(self, **kwargs):
        params = dict(initial_algorithm="hug_left", starting_depth=7)
        params.update(kwargs)
        super().__init__(**params)


class MuchDeeperEdgeHuggerBot(ParameterizableBot):
    """Same as DeeperEdgeHuggerBot, but start minmax earlier and only cares about wins/losses."""

    def __init__(self, **kwargs):
        params = dict(initial_algorithm="hug_left", starting_depth=6, scorer=win_or_loss)
        params.update(kwargs)
        super().__init__(**params)


class TwoLevelsDeeperEdgeHuggerBot(ParameterizableBot):
    """Same as MuchDeeperEdgeHuggerBot, but start minmax earlier and only cares about wins/losses."""

    def __init__(self, **kwargs):
        params = dict(initial_algorithm="hug_left", starting_depth=4, scorer=win_or_loss)
        params.update(kwargs)
        super().__init__(**params)


class FullDepthBot(ParameterizableBot):
    """Uses the opening book when covered, then falls back to exact minmax."""

    def __init__(self, **kwargs):
        params = dict(initial_algorithm="hug_left", starting_depth=1, shuffle=False)
        params.update(kwargs)
        super().__init__(**params)


class PyramidBot(ParameterizableBot):
    """Tries to draw a pyramid in the top part of the board."""

    def __init__(self, **kwargs):
        params = dict(initial_algorithm="pyramid", starting_depth=8, scorer=win_or_loss)
        params.update(kwargs)
        super().__init__(**params)


def create_bot(bot_spec: str) -> Any:
    """
    Creates a bot from a specification string.
    Format: BotClassName[:param1=val1,param2=val2]
    """
    if ":" in bot_spec:
        class_name, params_str = bot_spec.split(":", 1)
        params = {}
        for pair in params_str.split(","):
            if "=" in pair:
                k, v = pair.split("=", 1)
                # Convert types
                if v.lower() == "true":
                    v = True
                elif v.lower() == "false":
                    v = False
                elif v.lower() == "none":
                    v = None
                elif v.lower() == "win_or_loss":
                    v = win_or_loss
                else:
                    try:
                        v = int(v)
                    except ValueError:
                        try:
                            v = float(v)
                        except ValueError:
                            pass
                params[k] = v
        bot_class = getattr(sys.modules[__name__], class_name)
        return bot_class(**params)
    else:
        bot_class = getattr(sys.modules[__name__], bot_spec)
        return bot_class()


def convert_legacy_move(move: int) -> int:
    move = [
        0,
        6, 7,
        12, 13, 14,
        18, 19, 20, 21,
        24, 25, 26, 27, 28,
        30, 31, 32, 33, 34, 35
    ][move]
    return move


def legacy_move_converter(get_opponent_action: Callable[[Any, Any, Board], int]) -> Callable[[Any, Any, Board], int]:
    @functools.wraps(get_opponent_action)
    def wrapper(obs, env, board: Board) -> int:
        move = get_opponent_action(obs, env, board)
        return convert_legacy_move(move)

    return wrapper


def ask_player3(_, __, board) -> int:
    # Read move:
    print('Enter your move (A-U):')
    pin = input()
    move = ord(pin[0].upper()) - 65
    # Convert to lower triangle of 6x6 grid.
    return convert_legacy_move(move)


def main():
    bot = TwoLevelsDeeperEdgeHuggerBot()
    game_loop(ask_player3, legacy_move_converter(bot.get_opponent_action))


if __name__ == '__main__':
    main()
