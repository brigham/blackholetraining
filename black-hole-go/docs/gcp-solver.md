# GCP Solver Runbook

This project has a helper script for running `cmd/solve_v3` on a large Google
Compute Engine spot VM.

## Defaults

`scripts/deploy_gcp.sh` defaults to:

- project: set `GCP_PROJECT_ID` to your Google Cloud project ID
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
- terminated instance action: `start`
- instance termination action: `STOP`
- spot preemption notice duration for new/recreated VMs: `120s`
- VM preemption watcher: enabled

All defaults can be overridden with environment variables.

## Start Or Resume

```bash
./scripts/deploy_gcp.sh
```

To use a different project or a deeper book:

```bash
GCP_PROJECT_ID=blackhole BOOK_DEPTH=5 ./scripts/deploy_gcp.sh
```

To ask Compute Engine Capacity Advisor for the current best Spot zone in a
region before deploying:

```bash
GCP_REGION=us-central1 ./scripts/recommend_gcp_spot_zone.sh
```

Then deploy with the recommended zone:

```bash
GCP_ZONE=us-central1-c ./scripts/deploy_gcp.sh
```

Set `SPOT_CAPACITY_OUTPUT=export` to print only an `export GCP_ZONE=...` line,
or `SPOT_CAPACITY_OUTPUT=json` to inspect all returned zone candidates. The
advisor result is a real-time hint, not a capacity guarantee.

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
SHOW_GCP_PRICE=1
INSTANCE_TERMINATION_ACTION=STOP
SPOT_PREEMPTION_NOTICE_DURATION=120s
ENABLE_PREEMPTION_WATCHER=1
```

The script:

1. Creates the GCS bucket if needed.
2. Builds `solve_linux` for Linux AMD64.
3. Creates, reuses, or restarts a spot VM, printing a best-effort public spot
   compute price estimate before create/start actions.
4. Installs helper scripts, including a metadata watcher that sends SIGTERM to
   `solve_linux` when the VM receives a spot preemption notice.
5. Copies the binary to the VM.
6. Restores `tt_v3_shards`, `book_v3.jsonl`, `book_v3.jsonl.progress.jsonl`, and `status_v3.json` from GCS if present.
7. Uploads local checkpoint/book artifacts if present.
8. Starts `solve_linux` in the background with `GCS_BUCKET` set.

The price estimate uses the Cloud Billing Catalog API through the current
`gcloud` credentials and is non-fatal if pricing cannot be fetched. It covers
spot VM CPU/RAM only; boot disk, network, external IP, taxes, credits, and any
custom contract pricing are not included. Set `SHOW_GCP_PRICE=0` to skip it.

If the spot VM exists in `TERMINATED` state, the deploy script starts it by
default instead of deleting it. This preserves the boot disk and any on-VM
artifacts that did not make it to GCS before preemption. Set
`TERMINATED_INSTANCE_ACTION=recreate` when you intentionally want to discard the
existing VM and create a fresh one, for example after changing machine, image, or
boot-disk settings.

New or recreated spot VMs request `SPOT_PREEMPTION_NOTICE_DURATION=120s`, which
requires the `gcloud beta` component. Existing VMs keep the preemption-notice
setting they were created with; use `TERMINATED_INSTANCE_ACTION=recreate` if you
need to apply a changed notice duration. Set `SPOT_PREEMPTION_NOTICE_DURATION=`
to create VMs without the beta-only flag.

Before preserving VM artifacts back to GCS, `gcp_sync_artifacts.sh` compares the
local `status_v3.json.updated_at` timestamp with the bucket's `status_v3.json`.
It uploads from the VM only when the VM status is at least as new as the bucket
status, or when the bucket has no status yet. This prevents an older preserved
boot disk in another zone from overwriting newer bucket artifacts when switching
zones. Set `ALLOW_STALE_VM_ARTIFACT_UPLOAD=1` only for a deliberate manual
recovery where the VM disk is known to be the source of truth.

The helper also validates JSON and JSONL artifacts and skips corrupt files
instead of uploading them over the bucket copy. The solver also validates
JSON/JSONL payloads before its own GCS uploads.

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
gcloud compute instances stop black-hole-solver \
  --project=blackhole \
  --zone=us-central1-a
```

Stopping preserves the VM and attached persistent disks. To remove the VM and
its auto-delete boot disk:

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
