# GCP Solver Runbook

This project has a helper script for running `cmd/solve_v3` on a large Google
Compute Engine spot VM.

## Defaults

`scripts/deploy_gcp.sh` defaults to:

- project: `your-gcp-project`
- zone: `us-central1-a`
- instance: `black-hole-solver`
- machine: `c3-highcpu-88`
- bucket: `gs://black-hole-checkpoints-$PROJECT_ID`
- sharded transposition table directory: `tt_v3_shards`
- flat transposition table fallback: `tt_v3.bin`
- opening book: `book_v3.jsonl`
- opening book progress: `book_v3.jsonl.progress.jsonl`
- book depth: `4`
- checkpoint interval: `5m`
- status file: `status_v3.json`
- status interval: `30s`

All defaults can be overridden with environment variables.

## Start Or Resume

```bash
./scripts/deploy_gcp.sh
```

To use a different project or a deeper book:

```bash
GCP_PROJECT_ID=blackhole BOOK_DEPTH=5 ./scripts/deploy_gcp.sh
```

Useful overrides:

```bash
GCP_PROJECT_ID=blackhole
GCP_ZONE=us-central1-a
GCP_MACHINE_TYPE=c3-highcpu-88
GCS_BUCKET=black-hole-checkpoints-blackhole
BOOK_DEPTH=4
BOOK_FILE=book_v3.jsonl
TT_SHARDS_DIR=tt_v3_shards
TT_FILE=tt_v3.bin
CHECKPOINT_INTERVAL=5m
STATUS_FILE=status_v3.json
STATUS_INTERVAL=30s
TT_BITS=28
```

The script:

1. Creates the GCS bucket if needed.
2. Builds `solve_linux` for Linux AMD64.
3. Creates or reuses a spot VM.
4. Copies the binary to the VM.
5. Restores `tt_v3_shards`, `book_v3.jsonl`, `book_v3.jsonl.progress.jsonl`, and `status_v3.json` from GCS if present.
6. Uploads local checkpoint/book artifacts if present.
7. Starts `solve_linux` in the background with `GCS_BUCKET` set.

`TT_BITS` controls the in-memory transposition table size as `2^TT_BITS`
entries. The default full game value is `28`; the `smallgame` build defaults to
`20`. Increase this only when the VM has enough memory for the Go process and OS
cache.

## Monitor

For a compact live status view from GCS:

```bash
GCP_PROJECT_ID=blackhole \
GCS_BUCKET=black-hole-checkpoints-blackhole \
scripts/watch_gcp.sh
```

Set `WATCH_LOGS=1` to also tail `solve_v3.log` over SSH:

```bash
WATCH_LOGS=1 scripts/watch_gcp.sh
```

`watch_gcp.sh` treats a non-complete status file whose `updated_at` timestamp is
older than `WATCH_STALE_AFTER` seconds as stale, then verifies the VM state with
`gcloud compute instances describe`. The default stale threshold is `180`
seconds, and verification is rate-limited by `WATCH_VERIFY_INTERVAL`, which
defaults to `60` seconds. Set `WATCH_STALE_AFTER=0` to disable this check.

The status file includes:

- phase, elapsed time, hostname, pid
- total nodes, lifetime nodes/sec, interval nodes/sec, depth profile
- Go memory and goroutine counts
- TT size, shard count, dirty shard count
- latest checkpoint and sync result
- book totals for existing/written entries and progress records
- per-ply book entry/progress counters
- current book line, active child searches, slowest completed child
- last durable book-progress timestamp

Raw log tail:

```bash
gcloud compute ssh black-hole-solver \
  --project=blackhole \
  --zone=us-central1-a \
  --command 'tail -f solve_v3.log'
```

## Download Artifacts

From the VM:

```bash
gcloud compute scp black-hole-solver:~/tt_v3.bin . \
  --project=blackhole \
  --zone=us-central1-a

gcloud compute scp --recurse black-hole-solver:~/tt_v3_shards . \
  --project=blackhole \
  --zone=us-central1-a

gcloud compute scp black-hole-solver:~/book_v3.jsonl . \
  --project=blackhole \
  --zone=us-central1-a

gcloud compute scp black-hole-solver:~/book_v3.jsonl.progress.jsonl . \
  --project=blackhole \
  --zone=us-central1-a

gcloud compute scp black-hole-solver:~/status_v3.json . \
  --project=blackhole \
  --zone=us-central1-a
```

From GCS:

```bash
gsutil -m rsync -r gs://black-hole-checkpoints-blackhole/tt_v3_shards tt_v3_shards
gsutil cp gs://black-hole-checkpoints-blackhole/book_v3.jsonl .
gsutil cp gs://black-hole-checkpoints-blackhole/book_v3.jsonl.progress.jsonl .
gsutil cp gs://black-hole-checkpoints-blackhole/status_v3.json .
```

## Stop Spending

Spot instances are cheaper but still bill while running.

```bash
gcloud compute instances delete black-hole-solver \
  --project=blackhole \
  --zone=us-central1-a
```

## Notes

`cmd/solve_v3` writes two durable book artifacts. `book_v3.jsonl` contains
completed book positions. `book_v3.jsonl.progress.jsonl` contains completed
child move evaluations, so an interrupted run can resume without losing all work
inside a not-yet-completed book position.

The transposition table is a search accelerator and may be saturated or
partially replaced. Sharded checkpoints are synced with `gsutil rsync`, so each
checkpoint uploads only changed shard files instead of one large flat file.

`status_v3.json` is intentionally small and syncs more frequently than TT
checkpoints. Use it to confirm that the run is making durable progress and that
GCS syncs are succeeding before letting a spot VM run unattended for long
periods.
