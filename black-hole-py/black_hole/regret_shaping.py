"""Prototype: regret-shaped reward for Black Hole.

Motivation
----------
Under perfect play this variant is a forced first-player win (best P2 can do is
lose by 1). So an absolute-margin reward gives the two sides different, unequal
ceilings, and a win/loss reward gives the doomed P2 side no gradient at all.

Regret shaping fixes both. Define the exact minimax value V*(s) = the
game-theoretic point margin (P1 perspective) reachable from state s with perfect
play by both sides. At an agent decision in state s (agent to move), the regret
of playing a -> s_a is, in the *agent's* perspective:

    regret = persp(V*(s)) - persp(V*(s_a))            >= 0

because s is the agent's turn, so persp(V*(s)) is the best it can guarantee, and
no move can do better. The shaped reward is `-regret`:

    * 0  for a game-theoretically optimal move,
    * negative, proportional to the value thrown away, for a mistake.

Both players now share a ceiling of 0 (play perfectly = zero regret), and the
losing side keeps a dense, learnable signal ("give up 1 point" >> "give up 6").

Value oracle
------------
V* comes from exact minimax (`maxmin`/`minmax`, no heuristic scorer) when the
position is shallow enough to solve, and from the precomputed opening book for
early plies. The mid-opening band between the two (see ``optimal_value_p1``)
is not yet covered; callers should treat a ``None`` value as "cannot shape this
step" and fall back to the plain dense margin reward there.

Note: the board (`mutable_black_hole_game.Board`) is mutated in place, so this
module works move-by-move via ``play_direct``/``undo`` rather than holding
distinct before/after boards.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

import gymnasium

from black_hole_env.envs.mutable_black_hole_game import Board
from black_hole.minmax import maxmin, minmax

# Default exact-solve budget, measured in empty cells remaining. A fresh board
# has 21 empties; each ply fills one. Exact solve cost grows ~factorially in the
# empty count, so ~12 is a practical ceiling for on-the-fly shaping; raise it if
# you have a faster solver wired in.
DEFAULT_MAX_SOLVE_EMPTIES = 12

_DEFAULT_BOOK = (
    Path(__file__).resolve().parents[2]
    / "black-hole-ts" / "artifacts" / "solver6_book.jsonl"
)


def _cells_key(board: Board) -> tuple:
    return tuple(int(c) for c in board.dangerous_cells)


def _empties(board: Board) -> int:
    return sum(1 for c in board.dangerous_cells if c == 0)


def _agent_is_p1(board: Board) -> bool:
    """True if the player to move places a positive (P1) tile.

    `next_move_value()` is signed: it cycles 1, -1, 2, -2, ..., 10, -10, so a
    positive value means it is P1's turn and a negative value means P2's.
    """
    return board.next_move_value > 0


class RegretShaper:
    """Computes regret-shaped per-move rewards from an exact-value oracle.

    Parameters
    ----------
    book_path:
        JSONL opening book (solver output). Each line carries the full `cells`
        layout and its exact `score` (V*, P1 perspective); we key on `cells` so
        the lookup is independent of the solver's internal hash.
    max_solve_empties:
        Positions with at most this many empty cells are solved exactly on
        demand; deeper positions fall back to the book (or `None`).
    """

    def __init__(self, book_path: Optional[Path] = None,
                 max_solve_empties: int = DEFAULT_MAX_SOLVE_EMPTIES):
        self.max_solve_empties = max_solve_empties
        self._book: dict[tuple, int] = {}
        self._solve_cache: dict[tuple, int] = {}
        path = _DEFAULT_BOOK if book_path is None else Path(book_path)
        if path.exists():
            self._load_book(path)

    def _load_book(self, path: Path) -> None:
        with path.open() as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                entry = json.loads(line)
                cells = entry.get("cells")
                if cells is not None and "score" in entry:
                    self._book[tuple(cells)] = int(entry["score"])

    def optimal_value_p1(self, board: Board) -> Optional[int]:
        """Exact minimax margin (P1 perspective), or None if out of coverage.

        The solver mutates `board` during search but restores it via `undo`, so
        the board is unchanged on return.
        """
        if board.is_game_over():
            return board.score()

        key = _cells_key(board)
        cached = self._solve_cache.get(key)
        if cached is not None:
            return cached

        if _empties(board) <= self.max_solve_empties:
            # maxmin: P1 (maximizer) to move; minmax: P2 (minimizer) to move.
            # No scorer => search bottoms out at the true terminal margin, so the
            # value is the exact game-theoretic result, not a heuristic.
            solver = maxmin if _agent_is_p1(board) else minmax
            value = int(solver(board)[1])
            self._solve_cache[key] = value
            return value

        return self._book.get(key)

    def move_regret(self, board: Board, move: int) -> Optional[float]:
        """Regret (>= 0) of playing `move` in `board`, in the mover's perspective.

        Leaves `board` unmodified (plays then undoes). Returns None if either the
        position or its successor is outside oracle coverage.
        """
        v_before = self.optimal_value_p1(board)
        if v_before is None:
            return None
        mover_is_p1 = _agent_is_p1(board)

        board.play_direct(move)
        try:
            v_after = self.optimal_value_p1(board)
        finally:
            board.undo()
        if v_after is None:
            return None

        # Flip to the mover's perspective so regret is non-negative for both sides.
        sign = 1 if mover_is_p1 else -1
        regret = sign * (v_before - v_after)
        # Clamp tiny negatives from oracle-coverage seams; perfect play => 0.
        return max(0.0, float(regret))

    def shaped_reward(self, board: Board, move: int) -> Optional[float]:
        """Shaped reward = -regret (0 for an optimal move, else negative)."""
        regret = self.move_regret(board, move)
        if regret is None:
            return None
        return -regret if regret else 0.0  # avoid -0.0 for an optimal move


class RegretShapingWrapper(gymnasium.Wrapper):
    """Replace the env's dense margin reward with potential-based regret shaping.

    Wrap the *base* single-move env (inside any opponent wrapper) so every move --
    agent's and opponent's -- is rescored. For a move s -> s' we emit the
    P1-perspective potential difference

        reward = V*(s') - V*(s)

    in place of the banked-score delta. This is potential-based shaping: summed
    over an episode it telescopes to (terminal margin - V*(root)), so the optimal
    policy is unchanged, but every move now carries an optimality-aware signal.
    Because it stays in P1 perspective, the downstream opponent wrapper's existing
    sign-flip turns it into "-regret" for a P2 agent automatically.

    When either endpoint is outside oracle coverage (the mid-opening band between
    the book and the exact-solve budget), the move keeps the env's original dense
    reward. Illegal-move sentinels (-100) are passed through untouched.
    """

    def __init__(self, env, shaper: Optional[RegretShaper] = None,
                 max_solve_empties: int = DEFAULT_MAX_SOLVE_EMPTIES):
        super().__init__(env)
        self.shaper = shaper or RegretShaper(max_solve_empties=max_solve_empties)

    def step(self, action):
        # The board mutates in place, so capture V*(s) before stepping. (The
        # solver restores the board, so this does not corrupt env state.)
        board = self.env.unwrapped.board
        v_before = self.shaper.optimal_value_p1(board)

        obs, reward, terminated, truncated, info = self.env.step(action)

        if reward != -100 and not truncated and v_before is not None:
            v_after = self.shaper.optimal_value_p1(self.env.unwrapped.board)
            if v_after is not None:
                reward = float(v_after - v_before)
        return obs, reward, terminated, truncated, info
