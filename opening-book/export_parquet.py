"""Export the six-row opening book as a Hugging Face dataset directory."""

import argparse
from contextlib import ExitStack
from itertools import permutations
import json
from pathlib import Path
import shutil
from struct import Struct
from tempfile import TemporaryDirectory

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq


ROOT = Path(__file__).resolve().parent
CELL_COUNT = 21
BATCH_SIZE = 65536
MISSING = -128
EXPECTED_COUNTS = (1, 5, 73, 1333, 23940, 406920, 6505800)
ROW = Struct(f"{CELL_COUNT * 2}b")
SCHEMA = pa.schema([
    ("ply", pa.int8()),
    ("cells", pa.list_(pa.int8())),
    ("move_scores", pa.list_(pa.int8())),
])

# Each permutation is a gather map: output cell index -> input cell index.
COORDINATES = [(5 - row, row - col, col) for row in range(6) for col in range(row + 1)]
COORDINATE_INDEX = {coord: index for index, coord in enumerate(COORDINATES)}
GATHER_MAPS = [
    [COORDINATE_INDEX[tuple(coord[axis] for axis in axes)] for coord in COORDINATES]
    for axes in permutations(range(3))
]


def canonicalize(rows):
    original_cells, original_scores = np.hsplit(rows, 2)
    cells = original_cells.copy()
    scores = original_scores.copy()
    indexes = np.arange(len(rows))
    for gather in GATHER_MAPS[1:]:
        candidate = original_cells[:, gather]
        first_difference = (candidate != cells).argmax(axis=1)
        better = candidate[indexes, first_difference] < cells[indexes, first_difference]
        cells[better] = candidate[better]
        scores[better] = original_scores[better][:, gather]
    return np.concatenate((cells, scores), axis=1)


def source_rows(source):
    with source.open() as file:
        if source.suffix == ".jsonl":
            for line in file:
                if line.strip():
                    yield json.loads(line)
        else:
            yield from json.load(file)["entries"]


def pack_row(entry):
    cells = entry["cells"]
    ply = entry["ply"]
    if len(cells) != CELL_COUNT or sum(value != 0 for value in cells) != ply:
        raise ValueError(f"board does not match ply {ply}")
    scores = [MISSING] * CELL_COUNT
    for move in entry["moves"]:
        index, score = move["move"], move["score"]
        if not 0 <= index < CELL_COUNT or cells[index] or scores[index] != MISSING:
            raise ValueError(f"illegal or duplicate move {index}")
        if not MISSING < score <= 127:
            raise ValueError(f"move score out of range: {score}")
        scores[index] = score
    if scores.count(MISSING) != ply:
        raise ValueError("missing legal move scores")
    return ROW.pack(*cells, *scores)


def stage_rows(root, scratch, max_ply):
    sources = [(range(5), [root / "book_v3.jsonl"])]
    for ply in range(5, max_ply + 1):
        directory = root / ("results" if ply == 5 else f"results_ply{ply}")
        tasks = sorted(directory.glob("task_*.json"))
        if not tasks:
            raise ValueError(f"no solver tasks in {directory}")
        sources.append(((ply,), tasks))

    with ExitStack() as stack:
        files = [stack.enter_context((scratch / f"{ply}.raw").open("wb"))
                 for ply in range(max_ply + 1)]
        for allowed_plies, paths in sources:
            for path in paths:
                try:
                    for entry in source_rows(path):
                        if entry["version"] != 1 or entry.get("use_win_loss", False):
                            continue
                        ply = entry["ply"]
                        if ply not in allowed_plies:
                            raise ValueError(f"unexpected ply {ply}")
                        if ply <= max_ply:
                            files[ply].write(pack_row(entry))
                except (KeyError, TypeError, ValueError) as error:
                    raise ValueError(f"{path}: {error}") from error
            print(f"Read solver inputs for plies {allowed_plies[0]}–{allowed_plies[-1]}", flush=True)


def write_layer(source, output, ply):
    count = source.stat().st_size // ROW.size
    if not count:
        raise ValueError(f"no exact scores for ply {ply}")
    rows = np.memmap(source, mode="r+", dtype=np.int8, shape=(count, ROW.size))
    keys = np.empty(count, dtype=f"V{CELL_COUNT}")
    for start in range(0, count, BATCH_SIZE):
        batch = rows[start:start + BATCH_SIZE]
        batch[:] = canonicalize(batch)
        keys[start:start + len(batch)] = batch[:, :CELL_COUNT].copy().view(keys.dtype).ravel()
    order = keys.argsort()
    offsets = pa.array(np.arange(BATCH_SIZE + 1, dtype=np.int32) * CELL_COUNT)
    written = 0
    with pq.ParquetWriter(output, SCHEMA, compression="zstd") as writer:
        for start in range(0, count, BATCH_SIZE):
            indexes = order[start:start + BATCH_SIZE]
            previous = order[np.maximum(np.arange(start, start + len(indexes)) - 1, 0)]
            duplicate = keys[indexes] == keys[previous]
            if start == 0:
                duplicate[0] = False
            if np.any(rows[indexes[duplicate]] != rows[previous[duplicate]]):
                raise ValueError(f"conflicting move scores for a duplicate board at ply {ply}")
            batch = rows[indexes[~duplicate]]
            cells = batch[:, :CELL_COUNT].ravel()
            scores = batch[:, CELL_COUNT:].ravel()
            batch_offsets = offsets[:len(batch) + 1]
            writer.write_batch(pa.record_batch([
                pa.array(np.full(len(batch), ply, dtype=np.int8)),
                pa.ListArray.from_arrays(batch_offsets, pa.array(cells)),
                pa.ListArray.from_arrays(batch_offsets, pa.array(scores, mask=scores == MISSING)),
            ], schema=SCHEMA))
            written += len(batch)

    if written != EXPECTED_COUNTS[ply]:
        raise ValueError(f"ply {ply}: wrote {written:,} positions, expected {EXPECTED_COUNTS[ply]:,}")
    print(f"Ply {ply}: {written:,} positions", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=ROOT, help="opening-book source directory")
    parser.add_argument("--output", type=Path, default=ROOT / "parquet", help="new output directory")
    args = parser.parse_args()
    output = args.output.absolute()
    if output.exists():
        parser.error(f"output already exists: {output}")

    max_ply = len(EXPECTED_COUNTS) - 1
    try:
        with TemporaryDirectory(prefix=".book-export-", dir=output.parent) as temporary:
            scratch = Path(temporary)
            stage_rows(args.input, scratch, max_ply)
            release = scratch / "release"
            release.mkdir()
            for ply in range(max_ply + 1):
                write_layer(scratch / f"{ply}.raw", release / f"ply-{ply}.parquet", ply)
            shutil.copyfile(ROOT / "dataset-card.md", release / "README.md")
            release.rename(output)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(f"Wrote dataset to {output}")


if __name__ == "__main__":
    main()
