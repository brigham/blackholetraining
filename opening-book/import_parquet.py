"""Build the web app's v3 opening book from the public Parquet release."""

import argparse
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import numpy as np
import pyarrow.parquet as pq

from export_parquet import BATCH_SIZE, CELL_COUNT, EXPECTED_COUNTS, MISSING, ROOT, SCHEMA


DEFAULT_OUTPUT = ROOT.parent / "black-hole-ts" / "public" / "books" / "solver6" / "v3"


def stage_layer(source, destination, ply):
    with pq.ParquetFile(source) as parquet:
        if not parquet.schema_arrow.equals(SCHEMA):
            raise ValueError(f"{source}: expected int8 ply and lists of int8 cells and move_scores")
        expected = EXPECTED_COUNTS[ply]
        if parquet.metadata.num_rows != expected:
            raise ValueError(f"{source}: expected {expected:,} positions")

        # Use one temporary file per batch so the Go builder can read and
        # verify the largest ply with multiple workers.
        for index, batch in enumerate(parquet.iter_batches(batch_size=BATCH_SIZE)):
            plies = batch.column("ply")
            cells = batch.column("cells")
            scores = batch.column("move_scores")
            if plies.null_count or np.any(plies.to_numpy() != ply):
                raise ValueError(f"{source}: expected ply {ply} in every row")
            for column in (cells, scores):
                if column.null_count or np.any(np.diff(column.offsets.to_numpy()) != CELL_COUNT):
                    raise ValueError(f"{source}: expected {CELL_COUNT} values per cell and score list")

            cells = cells.flatten()
            scores = scores.flatten()
            if cells.null_count:
                raise ValueError(f"{source}: null board cell")
            cell_values = cells.to_numpy()
            occupied = scores.is_null().to_numpy(zero_copy_only=False)
            if np.any(occupied != (cell_values != 0)):
                raise ValueError(f"{source}: null scores must match occupied cells")

            rows = np.empty((len(batch), 1 + 2 * CELL_COUNT), dtype=np.int8)
            rows[:, 0] = ply
            rows[:, 1:1 + CELL_COUNT] = cell_values.reshape(-1, CELL_COUNT)
            rows[:, 1 + CELL_COUNT:] = scores.fill_null(MISSING).to_numpy().reshape(-1, CELL_COUNT)
            (destination / f"ply-{ply}-{index:04d}.bhrows").write_bytes(rows.tobytes())
    print(f"Staged ply {ply}: {expected:,} positions", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=ROOT / "downloaded", help="directory with ply-0.parquet through ply-6.parquet")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="v3 web book directory")
    parser.add_argument("--force", action="store_true", help="replace an existing v3 book")
    args = parser.parse_args()

    try:
        sources = [args.input / f"ply-{ply}.parquet" for ply in range(len(EXPECTED_COUNTS))]
        for source in sources:
            if not source.is_file():
                raise ValueError(f"missing {source}. Download all seven Parquet files first")
        with TemporaryDirectory(prefix="blackhole-book-import-") as tmp:
            for ply, source in enumerate(sources):
                stage_layer(source, Path(tmp), ply)
            build = ["go", "run", "./cmd/build_book_v3", "-import-rows", tmp,
                     "-out", str(args.output.absolute())]
            if args.force:
                build.append("-force")
            subprocess.run(build, cwd=ROOT.parent / "black-hole-go", check=True)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    except subprocess.CalledProcessError as error:
        parser.exit(error.returncode)


if __name__ == "__main__":
    main()
