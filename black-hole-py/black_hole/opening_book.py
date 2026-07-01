"""Compact, symmetry-aware access to the Go solver's JSONL opening book.

The source book is intentionally human-readable, but parsing hundreds of
megabytes into Python objects in every training worker is prohibitively
expensive.  This module builds a small fixed-record sidecar once and memory maps
it thereafter.  Sidecars are disposable: changing the source size or mtime
causes an atomic rebuild.
"""

from __future__ import annotations

import argparse
import fcntl
import json
import mmap
import os
import random
import struct
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

from black_hole_env.envs.mutable_black_hole_game import Board


DEFAULT_BOOK_PATH = (
    Path(__file__).resolve().parents[2] / "opening-book" / "book_v3.jsonl"
)

_MAGIC = b"BHPYBK1\0"
_FORMAT_VERSION = 1
_MISSING_MOVE_SCORE = -128
_HEADER = struct.Struct("<8sIQQbb6xQ")
_RECORD = struct.Struct("<QQbB21b")
_LOW_MASK = (1 << 64) - 1


class OpeningBookError(RuntimeError):
    """The configured opening book exists but is invalid or unreadable."""


def _build_symmetry_maps() -> tuple[tuple[int, ...], ...]:
    coordinates = []
    coordinate_to_index = {}
    for row in range(6):
        for col in range(row + 1):
            coordinate = (5 - row, row - col, col)
            coordinate_to_index[coordinate] = len(coordinates)
            coordinates.append(coordinate)

    maps = []
    for transform in range(6):
        transformed = []
        for i, j, k in coordinates:
            if transform == 0:
                result = (i, j, k)
            elif transform == 1:
                result = (k, i, j)
            elif transform == 2:
                result = (j, k, i)
            elif transform == 3:
                result = (i, k, j)
            elif transform == 4:
                result = (j, i, k)
            else:
                result = (k, j, i)
            transformed.append(coordinate_to_index[result])
        maps.append(tuple(transformed))
    return tuple(maps)


SYMMETRY_MAPS = _build_symmetry_maps()
INVERSE_SYMMETRY_MAPS = tuple(
    tuple(mapping.index(index) for index in range(21))
    for mapping in SYMMETRY_MAPS
)


def _encoded_cells(cells, order=range(21)) -> int:
    encoded = 0
    for index in order:
        value = int(cells[index])
        if value < -10 or value > 10:
            raise OpeningBookError(f"cell value outside [-10, 10]: {value}")
        encoded = (encoded << 5) | (value + 10)
    return encoded


def _split_key(encoded: int) -> tuple[int, int]:
    return encoded >> 64, encoded & _LOW_MASK


def _source_signature(path: Path) -> tuple[int, int]:
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns


def _cache_path(source: Path) -> Path:
    return source.with_name(source.name + ".pybook")


@dataclass(frozen=True)
class _Header:
    source_size: int
    source_mtime_ns: int
    min_ply: int
    max_ply: int
    count: int


def _read_header(cache: Path, signature: tuple[int, int]) -> Optional[_Header]:
    try:
        with cache.open("rb") as fh:
            raw = fh.read(_HEADER.size)
            if len(raw) != _HEADER.size:
                return None
            magic, version, size, mtime_ns, min_ply, max_ply, count = _HEADER.unpack(raw)
            if magic != _MAGIC or version != _FORMAT_VERSION:
                return None
            if (size, mtime_ns) != signature:
                return None
            expected_size = _HEADER.size + count * _RECORD.size
            if fh.seek(0, os.SEEK_END) != expected_size:
                return None
            return _Header(size, mtime_ns, min_ply, max_ply, count)
    except (OSError, struct.error):
        return None


def _edge_entry(path: Path, *, first: bool) -> dict:
    with path.open("rb") as fh:
        if first:
            for raw in fh:
                if raw.strip():
                    return json.loads(raw)
        else:
            end = fh.seek(0, os.SEEK_END)
            block_size = 64 * 1024
            start = max(0, end - block_size)
            while True:
                fh.seek(start)
                lines = fh.read(end - start).splitlines()
                for raw in reversed(lines):
                    if raw.strip():
                        return json.loads(raw)
                if start == 0:
                    break
                end = start
                start = max(0, start - block_size)
    raise OpeningBookError(f"opening book is empty: {path}")


def _source_coverage(path: Path) -> tuple[int, int]:
    try:
        first = _edge_entry(path, first=True)
        last = _edge_entry(path, first=False)
        min_ply = int(first["ply"])
        max_ply = int(last["ply"])
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        raise OpeningBookError(f"cannot read opening-book coverage from {path}: {exc}") from exc
    if not (0 <= min_ply <= max_ply <= 21):
        raise OpeningBookError(
            f"opening book must be sorted by ply; found coverage {min_ply}..{max_ply}"
        )
    return min_ply, max_ply


def _parse_record(entry: dict, line_number: int) -> tuple[int, bytes, int]:
    where = f"line {line_number}"
    try:
        if int(entry.get("version", -1)) != 1:
            raise ValueError(f"unsupported entry version {entry.get('version')!r}")
        if bool(entry.get("use_win_loss", False)):
            raise ValueError("win/loss-only books do not contain full move scores")
        cells = entry["cells"]
        if len(cells) != 21:
            raise ValueError(f"expected 21 cells, got {len(cells)}")
        ply = int(entry["ply"])
        score = int(entry["score"])
        if not (0 <= ply <= 20):
            raise ValueError(f"invalid ply {ply}")
        if not (-55 <= score <= 55):
            raise ValueError(f"invalid score {score}")

        move_scores = [_MISSING_MOVE_SCORE] * 21
        for move_score in entry["moves"]:
            move = int(move_score["move"])
            child_score = int(move_score["score"])
            if not (0 <= move < 21):
                raise ValueError(f"invalid move {move}")
            if not (-55 <= child_score <= 55):
                raise ValueError(f"invalid move score {child_score}")
            if move_scores[move] != _MISSING_MOVE_SCORE:
                raise ValueError(f"duplicate move {move}")
            move_scores[move] = child_score

        encoded = _encoded_cells(cells)
        high, low = _split_key(encoded)
        return encoded, _RECORD.pack(high, low, score, ply, *move_scores), ply
    except (KeyError, TypeError, ValueError, struct.error, OpeningBookError) as exc:
        raise OpeningBookError(f"invalid opening-book entry at {where}: {exc}") from exc


def _build_cache(source: Path, cache: Path, signature: tuple[int, int]) -> _Header:
    records: list[tuple[int, bytes]] = []
    min_ply = 22
    max_ply = -1
    try:
        with source.open(encoding="utf-8") as fh:
            for line_number, line in enumerate(fh, 1):
                if not line.strip():
                    continue
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError as exc:
                    raise OpeningBookError(
                        f"invalid JSON at {source}:{line_number}: {exc}"
                    ) from exc
                encoded, record, ply = _parse_record(entry, line_number)
                records.append((encoded, record))
                min_ply = min(min_ply, ply)
                max_ply = max(max_ply, ply)
    except OSError as exc:
        raise OpeningBookError(f"cannot read opening book {source}: {exc}") from exc

    if not records:
        raise OpeningBookError(f"opening book is empty: {source}")
    records.sort(key=lambda item: item[0])
    for previous, current in zip(records, records[1:]):
        if previous[0] == current[0]:
            raise OpeningBookError(f"duplicate board position in opening book {source}")

    header = _Header(signature[0], signature[1], min_ply, max_ply, len(records))
    temporary = cache.with_name(f"{cache.name}.tmp.{os.getpid()}")
    try:
        with temporary.open("wb") as fh:
            fh.write(_HEADER.pack(
                _MAGIC,
                _FORMAT_VERSION,
                header.source_size,
                header.source_mtime_ns,
                header.min_ply,
                header.max_ply,
                header.count,
            ))
            for _, record in records:
                fh.write(record)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(temporary, cache)
    except OSError as exc:
        raise OpeningBookError(f"cannot write opening-book cache {cache}: {exc}") from exc
    finally:
        try:
            temporary.unlink()
        except FileNotFoundError:
            pass
    return header


def _ensure_cache(source: Path, signature: tuple[int, int]) -> tuple[Path, _Header]:
    cache = _cache_path(source)
    header = _read_header(cache, signature)
    if header is not None:
        return cache, header

    lock_path = cache.with_name(cache.name + ".lock")
    try:
        with lock_path.open("a+b") as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            header = _read_header(cache, signature)
            if header is None:
                header = _build_cache(source, cache, signature)
            return cache, header
    except OSError as exc:
        raise OpeningBookError(f"cannot lock opening-book cache {lock_path}: {exc}") from exc


@dataclass(frozen=True)
class BookPosition:
    score: int
    ply: int
    move_scores: tuple[int, ...]
    symmetry: int


class OpeningBook:
    """Read-only memory-mapped opening book."""

    def __init__(self, source: Path, cache: Path, header: _Header):
        self.source = source
        self.min_ply = header.min_ply
        self.max_ply = header.max_ply
        self._count = header.count
        self._file = cache.open("rb")
        self._mmap = mmap.mmap(self._file.fileno(), 0, access=mmap.ACCESS_READ)

    def close(self) -> None:
        self._mmap.close()
        self._file.close()

    def _find(self, high: int, low: int):
        left = 0
        right = self._count
        while left < right:
            middle = (left + right) // 2
            offset = _HEADER.size + middle * _RECORD.size
            record_high, record_low = struct.unpack_from("<QQ", self._mmap, offset)
            if (record_high, record_low) < (high, low):
                left = middle + 1
            else:
                right = middle
        if left >= self._count:
            return None
        offset = _HEADER.size + left * _RECORD.size
        unpacked = _RECORD.unpack_from(self._mmap, offset)
        if unpacked[:2] != (high, low):
            return None
        return unpacked

    def lookup(self, board: Board) -> Optional[BookPosition]:
        ply = int(board.filled)
        if ply < self.min_ply or ply > self.max_ply:
            return None
        cells = board.dangerous_cells
        for symmetry, order in enumerate(INVERSE_SYMMETRY_MAPS):
            high, low = _split_key(_encoded_cells(cells, order))
            record = self._find(high, low)
            if record is not None:
                return BookPosition(
                    score=int(record[2]),
                    ply=int(record[3]),
                    move_scores=tuple(int(score) for score in record[4:]),
                    symmetry=symmetry,
                )
        return None

    def score(self, board: Board) -> Optional[int]:
        position = self.lookup(board)
        return None if position is None else position.score

    def choose_move(
        self,
        board: Board,
        scorer: Optional[Callable[[int], int]] = None,
        shuffle: bool = True,
    ) -> Optional[int]:
        position = self.lookup(board)
        if position is None:
            return None

        inverse = INVERSE_SYMMETRY_MAPS[position.symmetry]
        maximizing = board.next_move_value > 0
        best_value = None
        best_moves: list[int] = []
        for canonical_move, child_score in enumerate(position.move_scores):
            if child_score == _MISSING_MOVE_SCORE:
                continue
            live_move = inverse[canonical_move]
            if board.at_direct(live_move) != 0:
                continue
            value = child_score if scorer is None else int(scorer(child_score))
            if (best_value is None
                    or (maximizing and value > best_value)
                    or (not maximizing and value < best_value)):
                best_value = value
                best_moves = [live_move]
            elif value == best_value:
                best_moves.append(live_move)

        if not best_moves:
            return None
        return random.choice(best_moves) if shuffle else min(best_moves)


_OPEN_BOOKS: dict[tuple[Path, tuple[int, int]], OpeningBook] = {}


def get_opening_book(
    path: Optional[os.PathLike | str] = None,
    *,
    ply: Optional[int] = None,
) -> Optional[OpeningBook]:
    """Return the process-local mmap for ``path``, or None when unavailable.

    A missing source is an expected optional dependency.  Existing but invalid
    books raise OpeningBookError instead of silently weakening the bot.
    """
    source = Path(path) if path is not None else DEFAULT_BOOK_PATH
    source = source.expanduser().resolve()
    if not source.is_file():
        return None

    try:
        signature = _source_signature(source)
    except OSError:
        return None
    cache = _cache_path(source)
    header = _read_header(cache, signature)
    if header is None and ply is not None:
        min_ply, max_ply = _source_coverage(source)
        if ply < min_ply or ply > max_ply:
            return None
    elif header is not None and ply is not None:
        if ply < header.min_ply or ply > header.max_ply:
            return None

    key = (source, signature)
    existing = _OPEN_BOOKS.get(key)
    if existing is not None:
        return existing

    cache, header = _ensure_cache(source, signature)
    book = OpeningBook(source, cache, header)
    stale_keys = [cached_key for cached_key in _OPEN_BOOKS if cached_key[0] == source]
    for stale_key in stale_keys:
        # Drop the process cache reference without forcibly closing the old
        # mapping; a caller may still be finishing a lookup against it.
        _OPEN_BOOKS.pop(stale_key)
    _OPEN_BOOKS[key] = book
    return book


def main() -> None:
    parser = argparse.ArgumentParser(description="Build the Python mmap opening-book index.")
    parser.add_argument("book", nargs="?", type=Path, default=DEFAULT_BOOK_PATH)
    args = parser.parse_args()
    book = get_opening_book(args.book)
    if book is None:
        parser.error(f"opening book not found: {args.book}")
    cache = _cache_path(book.source)
    print(
        f"Indexed {book._count:,} positions (plies {book.min_ply}..{book.max_ply}) "
        f"at {cache} ({cache.stat().st_size / (1024 * 1024):.1f} MiB)"
    )


if __name__ == "__main__":
    main()
