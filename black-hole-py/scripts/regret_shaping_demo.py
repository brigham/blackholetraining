"""Demo / smoke test for regret-shaped reward.

Plays out an endgame (shallow enough to solve exactly) and prints, for each
move, the exact value before/after and the resulting shaped reward. An optimal
mover scores 0; a deliberately bad move scores negative.

Run:  uv run python scripts/regret_shaping_demo.py
"""

from black_hole_env.envs.mutable_black_hole_game import Board
from black_hole.minmax import maxmin, minmax
from black_hole.regret_shaping import RegretShaper, _agent_is_p1, _empties


def legal_moves(board: Board) -> list[int]:
    return [i for i, c in enumerate(board.dangerous_cells) if c == 0]


def cheap_move(board: Board) -> int:
    """Lowest-index legal move: deterministic and free, used only to *reach* the
    endgame. (Solving optimally from the root would solve the whole game.)"""
    return legal_moves(board)[0]


def best_move(board: Board) -> int:
    solver = maxmin if _agent_is_p1(board) else minmax
    # shuffle=False makes optimal-move selection deterministic so the demo's two
    # runs start from the identical endgame position.
    return int(solver(board, shuffle=False)[0])


def play_from(board: Board, shaper: RegretShaper, sabotage_ply: int | None = None):
    """Play optimally, except on `sabotage_ply` pick a worst move, and report regret."""
    ply = 0
    while not board.is_game_over():
        mover = "P1" if _agent_is_p1(board) else "P2"

        if sabotage_ply is not None and ply == sabotage_ply:
            # Pick the move that maximizes this mover's regret.
            worst, worst_reg = None, -1.0
            for m in legal_moves(board):
                r = shaper.move_regret(board, m)
                if r is not None and r > worst_reg:
                    worst, worst_reg = m, r
            chosen, tag = worst, "  <-- SABOTAGE"
        else:
            chosen, tag = best_move(board), ""

        v_before = shaper.optimal_value_p1(board)
        reward = shaper.shaped_reward(board, chosen)
        board.play_direct(chosen)
        v_after = shaper.optimal_value_p1(board)
        rstr = "n/a" if reward is None else f"{reward:+.1f}"
        print(f"  ply {ply:2d} {mover} plays cell {chosen:2d} | "
              f"V*(before)={v_before:+d} V*(after)={v_after:+d} | "
              f"shaped_reward={rstr}{tag}")
        ply += 1

    print(f"  final margin (P1 perspective): {board.score():+d}")


def main():
    shaper = RegretShaper()

    def restore() -> Board:
        # Reach the endgame with cheap deterministic moves (solving optimally from
        # the root would solve the whole game). Regret is measured relative to
        # whatever position we land in, so an arbitrary path is fine.
        b = Board()
        while _empties(b) > shaper.max_solve_empties:
            b.play_direct(cheap_move(b))
        return b

    print(f"Reached a position with {_empties(restore())} empty cells "
          f"(<= solve budget {shaper.max_solve_empties}).\n")

    print("== Perfect play from here (every shaped reward should be 0.0) ==")
    play_from(restore(), shaper)

    print("\n== Same start, but P2 sabotages its first move ==")
    probe = restore()
    idx = 0
    while _agent_is_p1(probe):
        probe.play_direct(best_move(probe))
        idx += 1
    play_from(restore(), shaper, sabotage_ply=idx)


if __name__ == "__main__":
    main()
