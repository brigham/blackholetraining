# GCP Solver Runbook

This project has a helper script for running `cmd/solve_v3` on a large Google
Compute Engine spot VM.

## Defaults

`scripts/deploy_gcp.sh` defaults to:

- project: `blackhole`
- zone: `us-central1-a`
- instance: `black-hole-solver`
- machine: `c3-highcpu-88`
- bucket: `gs://black-hole-checkpoints-blackhole`
- transposition table: `tt_v3.bin`
- opening book: `book_v3.jsonl`
- book depth: `4`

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
TT_FILE=tt_v3.bin
```

The script:

1. Creates the GCS bucket if needed.
2. Builds `solve_linux` for Linux AMD64.
3. Creates or reuses a spot VM.
4. Copies the binary to the VM.
5. Restores `tt_v3.bin` and `book_v3.jsonl` from GCS if present.
6. Uploads local `tt_v3.bin` and `book_v3.jsonl` if present.
7. Starts `solve_linux` in the background with `GCS_BUCKET` set.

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

gcloud compute scp black-hole-solver:~/book_v3.jsonl . \
  --project=blackhole \
  --zone=us-central1-a
```

From GCS:

```bash
gsutil cp gs://black-hole-checkpoints-blackhole/tt_v3.bin .
gsutil cp gs://black-hole-checkpoints-blackhole/book_v3.jsonl .
```

## Stop Spending

Spot instances are cheaper but still bill while running.

```bash
gcloud compute instances delete black-hole-solver \
  --project=blackhole \
  --zone=us-central1-a
```

## Notes

`cmd/solve_v3` now writes a durable opening book separately from the
transposition table. The TT is only a search accelerator and may be saturated or
partially replaced. The JSONL book is the artifact to keep for follow-up move
selection.
