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
TT_BITS=28
```

The script:

1. Creates the GCS bucket if needed.
2. Builds `solve_linux` for Linux AMD64.
3. Creates or reuses a spot VM.
4. Copies the binary to the VM.
5. Restores `tt_v3_shards`, `book_v3.jsonl`, and `book_v3.jsonl.progress.jsonl` from GCS if present.
6. Uploads local checkpoint/book artifacts if present.
7. Starts `solve_linux` in the background with `GCS_BUCKET` set.

`TT_BITS` controls the in-memory transposition table size as `2^TT_BITS`
entries. The default full game value is `28`; the `smallgame` build defaults to
`20`. Increase this only when the VM has enough memory for the Go process and OS
cache.

## Monitor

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
```

From GCS:

```bash
gsutil -m rsync -r gs://black-hole-checkpoints-blackhole/tt_v3_shards tt_v3_shards
gsutil cp gs://black-hole-checkpoints-blackhole/book_v3.jsonl .
gsutil cp gs://black-hole-checkpoints-blackhole/book_v3.jsonl.progress.jsonl .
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
