import json
import os
from pathlib import Path
from unittest.mock import patch

from black_hole import bots
from black_hole.opening_book import (
    INVERSE_SYMMETRY_MAPS,
    OpeningBookError,
    _HEADER,
    _RECORD,
    _cache_path,
    get_opening_book,
)
from black_hole.regret_shaping import RegretShaper
from black_hole_env.envs.mutable_black_hole_game import Board


BASE_MOVES = [0, 2, 8, 10]


def _board(moves=BASE_MOVES):
    board = Board()
    for move in moves:
        board.play_direct(move)
    return board


def _entry(board, *, score=5, move_scores=None):
    if move_scores is None:
        move_scores = {move: 0 for move in range(21) if board.at_direct(move) == 0}
    return {
        "version": 1,
        "hash": "0000000000000000",
        "ply": int(board.filled),
        "next_move": int(board.next_move_value),
        "score": score,
        "best_move": next(iter(move_scores)),
        "moves": [
            {"move": move, "score": child_score}
            for move, child_score in move_scores.items()
        ],
        "cells": [int(cell) for cell in board.dangerous_cells],
        "use_win_loss": False,
    }


def _write_book(path: Path, entries) -> None:
    path.write_text("".join(json.dumps(entry) + "\n" for entry in entries))


def test_mmap_lookup_transforms_moves_for_all_symmetries(tmp_path):
    source = tmp_path / "book.jsonl"
    canonical = _board()
    move_scores = {
        move: (5 if move == 4 else 1 if move == 7 else 0)
        for move in range(21)
        if canonical.at_direct(move) == 0
    }
    _write_book(source, [_entry(canonical, move_scores=move_scores)])
    book = get_opening_book(source, ply=4)

    assert book is not None
    assert _cache_path(source).stat().st_size == _HEADER.size + _RECORD.size
    for inverse in INVERSE_SYMMETRY_MAPS:
        live = _board([inverse[move] for move in BASE_MOVES])
        assert book.score(live) == 5
        assert book.choose_move(live, shuffle=False) == inverse[4]


def test_book_preserves_scorer_and_shuffle_semantics(tmp_path):
    source = tmp_path / "book.jsonl"
    board = _board()
    move_scores = {
        move: (1 if move == 4 else 5 if move == 7 else -2)
        for move in range(21)
        if board.at_direct(move) == 0
    }
    _write_book(source, [_entry(board, move_scores=move_scores)])
    book = get_opening_book(source, ply=4)
    win_or_loss = lambda score: 1 if score > 0 else -1 if score < 0 else 0

    assert book is not None
    assert book.choose_move(board, shuffle=False) == 7
    assert book.choose_move(board, scorer=win_or_loss, shuffle=False) == 4
    with patch("black_hole.opening_book.random.choice", side_effect=lambda moves: moves[-1]):
        assert book.choose_move(board, scorer=win_or_loss, shuffle=True) == 7


def test_cache_rebuilds_when_source_changes(tmp_path):
    source = tmp_path / "book.jsonl"
    first = _board()
    _write_book(source, [_entry(first)])
    original = get_opening_book(source, ply=4)
    cache = _cache_path(source)
    first_cache_mtime = cache.stat().st_mtime_ns

    second = _board([0, 2, 8, 11])
    _write_book(source, [_entry(first), _entry(second, score=3)])
    source_stat = source.stat()
    os.utime(source, ns=(source_stat.st_atime_ns, source_stat.st_mtime_ns + 1_000_000))
    rebuilt = get_opening_book(source, ply=4)

    assert original is not rebuilt
    assert rebuilt.score(second) == 3
    assert cache.stat().st_mtime_ns >= first_cache_mtime
    assert cache.stat().st_size == _HEADER.size + 2 * _RECORD.size


def test_out_of_coverage_does_not_build_cache(tmp_path):
    source = tmp_path / "book.jsonl"
    _write_book(source, [_entry(_board())])

    assert get_opening_book(source, ply=10) is None
    assert not _cache_path(source).exists()


def test_invalid_existing_book_is_not_silently_ignored(tmp_path):
    source = tmp_path / "book.jsonl"
    source.write_text("not json\n")

    try:
        get_opening_book(source, ply=0)
    except OpeningBookError as exc:
        assert "coverage" in str(exc)
    else:
        raise AssertionError("expected invalid opening book to raise")


def test_parameterizable_bot_gates_book_by_starting_depth():
    board = _board([0, 2])  # ply 2, next tile +2
    fake_book = type("FakeBook", (), {"choose_move": lambda *args, **kwargs: 6})()
    bot = bots.ParameterizableBot(starting_depth=2, shuffle=False)

    with patch("black_hole.bots.get_opening_book", return_value=fake_book) as get_book:
        assert bot.get_opponent_action(None, None, board) == 6
        get_book.assert_called_once_with(None, ply=2)

    early = Board()  # abs(next tile) 1 is below depth 2
    with patch("black_hole.bots.get_opening_book") as get_book:
        bot.get_opponent_action(None, None, early)
        get_book.assert_not_called()


def test_parameterizable_bot_falls_back_to_minmax_on_book_miss():
    board = _board([0, 2])
    bot = bots.ParameterizableBot(starting_depth=2, shuffle=False, max_search_depth=21)
    with (
        patch("black_hole.bots.get_opening_book", return_value=None),
        patch("black_hole.bots.maxmin", return_value=(9, 1)) as solver,
    ):
        assert bot.get_opponent_action(None, None, board) == 9
        solver.assert_called_once_with(board, scorer=None, shuffle=False)


def test_full_depth_bot_defaults_and_factory():
    bot = bots.create_bot("FullDepthBot")
    assert isinstance(bot, bots.FullDepthBot)
    assert bot.starting_depth == 1
    assert bot.shuffle is False
    assert bot.use_opening_book is True


def test_regret_shaper_uses_shared_symmetry_aware_book(tmp_path):
    source = tmp_path / "book.jsonl"
    canonical = _board()
    _write_book(source, [_entry(canonical, score=5)])
    inverse = INVERSE_SYMMETRY_MAPS[4]
    live = _board([inverse[move] for move in BASE_MOVES])
    shaper = RegretShaper(book_path=source, max_solve_empties=0)

    assert shaper.optimal_value_p1(live) == 5
