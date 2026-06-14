#!/usr/bin/env bash
set -euo pipefail

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-your-gcp-project}"
ZONE="${GCP_ZONE:-us-central1-a}"
INSTANCE_NAME="${GCP_INSTANCE_NAME:-black-hole-solver}"
MACHINE_TYPE="${GCP_MACHINE_TYPE:-c3-highcpu-88}" # 88 vCPU
IMAGE_FAMILY="${GCP_IMAGE_FAMILY:-ubuntu-2204-lts}"
IMAGE_PROJECT="${GCP_IMAGE_PROJECT:-ubuntu-os-cloud}"
BOOT_DISK_SIZE="${GCP_BOOT_DISK_SIZE:-200GB}"
BOOT_DISK_TYPE="${GCP_BOOT_DISK_TYPE:-pd-balanced}"
BUCKET_NAME="${GCS_BUCKET:-black-hole-checkpoints-$PROJECT_ID}"
TT_FILE="${TT_FILE:-tt_v3.bin}"
TT_SHARDS_DIR="${TT_SHARDS_DIR:-tt_v3_shards}"
BOOK_FILE="${BOOK_FILE:-book_v3.jsonl}"
BOOK_DEPTH="${BOOK_DEPTH:-4}"
BOOK_PARALLEL_PLY="${BOOK_PARALLEL_PLY:-4}"
BOOK_WORKERS="${BOOK_WORKERS:-0}"
CHECKPOINT_INTERVAL="${CHECKPOINT_INTERVAL:-5m}"
TT_BITS="${TT_BITS:-}"
STATUS_FILE="${STATUS_FILE:-status_v3.json}"
STATUS_INTERVAL="${STATUS_INTERVAL:-30s}"
REMOTE_LOG="${REMOTE_LOG:-solve_v3.log}"
TERMINATED_INSTANCE_ACTION="${TERMINATED_INSTANCE_ACTION:-recreate}"
RUNNING_JOB_ACTION="${RUNNING_JOB_ACTION:-prompt}" # prompt, restart, or keep
SAFE_STOP_POLL_INTERVAL="${SAFE_STOP_POLL_INTERVAL:-15}"
SAFE_STOP_TIMEOUT="${SAFE_STOP_TIMEOUT:-3600}"

echo "--- 1. Ensuring GCS Bucket Exists ($BUCKET_NAME) ---"
if gsutil ls -b "gs://$BUCKET_NAME" >/dev/null 2>&1; then
    echo "Bucket already exists."
else
    echo "Creating bucket..."
    gsutil mb -p "$PROJECT_ID" -l "${GCS_LOCATION:-us-central1}" "gs://$BUCKET_NAME"
fi

echo "--- 2. Building Linux Binary ---"
GOOS=linux GOARCH=amd64 go build -o solve_linux ./cmd/solve_v3

echo "--- 3. Creating GCP Spot Instance ($MACHINE_TYPE) ---"
if gcloud compute instances describe "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" >/dev/null 2>&1; then
    INSTANCE_STATUS="$(gcloud compute instances describe "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --format='value(status)')"
    case "$INSTANCE_STATUS" in
        RUNNING|PROVISIONING|STAGING)
            echo "Instance $INSTANCE_NAME already exists with status $INSTANCE_STATUS. Reusing it."
            ;;
        TERMINATED)
            if [ "$TERMINATED_INSTANCE_ACTION" = "start" ]; then
                echo "Instance $INSTANCE_NAME is TERMINATED. Starting it..."
                gcloud compute instances start "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE"
            else
                echo "Instance $INSTANCE_NAME is TERMINATED. Deleting and recreating it..."
                gcloud compute instances delete "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --quiet
                gcloud compute instances create "$INSTANCE_NAME" \
                    --project="$PROJECT_ID" \
                    --zone="$ZONE" \
                    --machine-type="$MACHINE_TYPE" \
                    --provisioning-model=SPOT \
                    --preemptible \
                    --image-family="$IMAGE_FAMILY" \
                    --image-project="$IMAGE_PROJECT" \
                    --boot-disk-size="$BOOT_DISK_SIZE" \
                    --boot-disk-type="$BOOT_DISK_TYPE" \
                    --scopes=https://www.googleapis.com/auth/cloud-platform
            fi
            ;;
        *)
            echo "Instance $INSTANCE_NAME exists with unsupported status $INSTANCE_STATUS. Delete it or set a different GCP_INSTANCE_NAME."
            exit 1
            ;;
    esac
else
    gcloud compute instances create "$INSTANCE_NAME" \
        --project="$PROJECT_ID" \
        --zone="$ZONE" \
        --machine-type="$MACHINE_TYPE" \
        --provisioning-model=SPOT \
        --preemptible \
        --image-family="$IMAGE_FAMILY" \
        --image-project="$IMAGE_PROJECT" \
        --boot-disk-size="$BOOT_DISK_SIZE" \
        --boot-disk-type="$BOOT_DISK_TYPE" \
        --scopes=https://www.googleapis.com/auth/cloud-platform
fi

echo "Waiting for SSH to become ready..."
for attempt in $(seq 1 60); do
    STATUS="$(gcloud compute instances describe "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --format='value(status)')"
    if [ "$STATUS" = "TERMINATED" ]; then
        echo "Instance became TERMINATED while waiting for SSH. Spot capacity may have been reclaimed; rerun the deploy script."
        exit 1
    fi
    if [ "$STATUS" != "RUNNING" ]; then
        echo "Instance status is $STATUS; waiting..."
        sleep 5
        continue
    fi

    if gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "true" >/dev/null 2>&1; then
        echo "SSH is ready."
        break
    fi

    if [ "$attempt" -eq 60 ]; then
        echo "Timed out waiting for SSH. Check the instance serial log and firewall/OS Login settings."
        exit 1
    fi

    echo "SSH not ready yet ($attempt/60); retrying..."
    sleep 5
done

RUNNING_PIDS="$(gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "pgrep -x solve_linux || true" 2>/dev/null | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
if [ -n "$RUNNING_PIDS" ]; then
    echo "A solver job is already running on $INSTANCE_NAME: $RUNNING_PIDS"
    case "$RUNNING_JOB_ACTION" in
        prompt)
            if [ -t 0 ]; then
                read -r -p "Stop it safely, wait for its interrupt checkpoint to finish, then deploy/restart? [y/N] " answer
                case "$answer" in
                    y|Y|yes|YES)
                        RUNNING_JOB_ACTION="restart"
                        ;;
                    *)
                        RUNNING_JOB_ACTION="keep"
                        ;;
                esac
            else
                echo "RUNNING_JOB_ACTION=prompt but stdin is not interactive. Leaving the running job untouched."
                exit 0
            fi
            ;;
        restart|keep)
            ;;
        *)
            echo "Unsupported RUNNING_JOB_ACTION=$RUNNING_JOB_ACTION; use prompt, restart, or keep."
            exit 1
            ;;
    esac

    if [ "$RUNNING_JOB_ACTION" = "keep" ]; then
        echo "Leaving the running solver untouched. No files were uploaded or restored."
        exit 0
    fi

    echo "Sending SIGTERM to solve_linux so it can checkpoint before exiting..."
    gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "pkill -TERM -x solve_linux || true"
    echo "Waiting for solve_linux to exit after checkpointing..."
    elapsed=0
    while true; do
        RUNNING_PIDS="$(gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "pgrep -x solve_linux || true" 2>/dev/null | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
        if [ -z "$RUNNING_PIDS" ]; then
            echo "Previous solver exited; interrupt checkpoint is complete."
            break
        fi

        if [ "$SAFE_STOP_TIMEOUT" -gt 0 ] && [ "$elapsed" -ge "$SAFE_STOP_TIMEOUT" ]; then
            echo "Timed out after ${SAFE_STOP_TIMEOUT}s waiting for solve_linux to stop. It may still be checkpointing."
            echo "Check with: gcloud compute ssh $INSTANCE_NAME --project=$PROJECT_ID --zone=$ZONE --command 'tail -f $REMOTE_LOG'"
            exit 1
        fi

        echo "Still checkpointing/running after ${elapsed}s (pids: $RUNNING_PIDS); waiting..."
        sleep "$SAFE_STOP_POLL_INTERVAL"
        elapsed=$((elapsed + SAFE_STOP_POLL_INTERVAL))
    done
fi

# Always push any on-VM artifacts up to GCS before the restore below. By this
# point no solver is running (we either stopped it above or none was running),
# so the VM's files are static and as fresh as anything that exists. Doing this
# unconditionally guarantees the bucket is at-least-as-new as the VM, so the
# GCS->VM restore can never overwrite a newer on-VM file with an older bucket
# copy. This matters most when no solver was running (crash, or a preserved-disk
# preemption with TERMINATED_INSTANCE_ACTION=start), where the running-job
# branch above -- and its re-upload -- is skipped entirely.
echo "Preserving any newer on-VM artifacts to GCS before restoring..."
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "if [ -f ~/$BOOK_FILE ]; then gsutil cp ~/$BOOK_FILE gs://$BUCKET_NAME/$BOOK_FILE; fi; if [ -f ~/$BOOK_FILE.progress.jsonl ]; then gsutil cp ~/$BOOK_FILE.progress.jsonl gs://$BUCKET_NAME/$BOOK_FILE.progress.jsonl; fi; if [ -f ~/$STATUS_FILE ]; then gsutil cp ~/$STATUS_FILE gs://$BUCKET_NAME/$STATUS_FILE; fi; if [ -f ~/$TT_FILE ]; then gsutil cp ~/$TT_FILE gs://$BUCKET_NAME/$TT_FILE; fi; if [ -d ~/$TT_SHARDS_DIR ]; then gsutil -m rsync -r ~/$TT_SHARDS_DIR gs://$BUCKET_NAME/$TT_SHARDS_DIR; fi"

echo "--- 4. Initializing Files and Resuming from GCS ---"
# Upload the binary
gcloud compute scp solve_linux "$INSTANCE_NAME:~/" --project="$PROJECT_ID" --zone="$ZONE"

# Try to pull latest checkpoint/book from GCS onto the VM.
echo "Restoring TT shards from gs://$BUCKET_NAME/$TT_SHARDS_DIR ..."
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "mkdir -p ~/$TT_SHARDS_DIR && if gsutil -m rsync -r gs://$BUCKET_NAME/$TT_SHARDS_DIR ~/$TT_SHARDS_DIR; then shard_count=\$(find ~/$TT_SHARDS_DIR -name 'shard_*.bin' | wc -l); shard_size=\$(du -sh ~/$TT_SHARDS_DIR 2>/dev/null | awk '{print \$1}'); echo \"Restored TT shards: \$shard_count files, \$shard_size on disk.\"; else echo 'No remote TT shard checkpoint found, starting fresh.'; fi"
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "gsutil cp gs://$BUCKET_NAME/$TT_FILE ~/$TT_FILE || echo 'No remote flat TT checkpoint found.'"
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "gsutil cp gs://$BUCKET_NAME/$BOOK_FILE ~/$BOOK_FILE || echo 'No remote opening book found, starting fresh.'"
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "gsutil cp gs://$BUCKET_NAME/$BOOK_FILE.progress.jsonl ~/$BOOK_FILE.progress.jsonl || echo 'No remote opening book progress found.'"
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "gsutil cp gs://$BUCKET_NAME/$STATUS_FILE ~/$STATUS_FILE || echo 'No remote status file found.'"

echo "Checking VM GCS write access..."
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "echo ok > /tmp/black-hole-gcs-check && gsutil cp /tmp/black-hole-gcs-check gs://$BUCKET_NAME/black-hole-gcs-check && rm /tmp/black-hole-gcs-check"

# Also upload local artifacts if present to seed the VM, but only when the VM
# does not already have that artifact from the GCS restore above. Seeding
# unconditionally would let an older dev-machine copy clobber the fresher file
# the VM just restored, re-introducing the older-overwrites-newer problem the
# pre-restore upload step guards against. The remote "test ! -e" succeeds only
# when the path is absent on the VM.
vm_missing() {
    gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "test ! -e ~/$1" >/dev/null 2>&1
}
if [ -f "$TT_FILE" ]; then
    if vm_missing "$TT_FILE"; then
        echo "Uploading local $TT_FILE to seed search..."
        gcloud compute scp "$TT_FILE" "$INSTANCE_NAME:~/" --project="$PROJECT_ID" --zone="$ZONE"
    else
        echo "VM already has $TT_FILE from restore; skipping local seed."
    fi
fi
if [ -d "$TT_SHARDS_DIR" ]; then
    # The restore step always `mkdir -p`s the shard dir, so test its contents
    # (any shard_*.bin) rather than mere existence to decide whether GCS seeded it.
    if gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "! ls ~/$TT_SHARDS_DIR/shard_*.bin >/dev/null 2>&1" >/dev/null 2>&1; then
        echo "Uploading local $TT_SHARDS_DIR to seed search..."
        gcloud compute scp --recurse "$TT_SHARDS_DIR" "$INSTANCE_NAME:~/" --project="$PROJECT_ID" --zone="$ZONE"
    else
        echo "VM already has $TT_SHARDS_DIR shards from restore; skipping local seed."
    fi
fi
if [ -f "$BOOK_FILE" ]; then
    if vm_missing "$BOOK_FILE"; then
        echo "Uploading local $BOOK_FILE to seed opening book..."
        gcloud compute scp "$BOOK_FILE" "$INSTANCE_NAME:~/" --project="$PROJECT_ID" --zone="$ZONE"
    else
        echo "VM already has $BOOK_FILE from restore; skipping local seed."
    fi
fi
if [ -f "$BOOK_FILE.progress.jsonl" ]; then
    if vm_missing "$BOOK_FILE.progress.jsonl"; then
        echo "Uploading local $BOOK_FILE.progress.jsonl to seed opening book progress..."
        gcloud compute scp "$BOOK_FILE.progress.jsonl" "$INSTANCE_NAME:~/" --project="$PROJECT_ID" --zone="$ZONE"
    else
        echo "VM already has $BOOK_FILE.progress.jsonl from restore; skipping local seed."
    fi
fi

echo "--- 5. Starting Search in Background ---"
# GCS_BUCKET tells solve_v3 where to sync checkpoints and the opening book.
REMOTE_ENV="GCS_BUCKET=$BUCKET_NAME"
if [ -n "$TT_BITS" ]; then
    REMOTE_ENV="$REMOTE_ENV TT_BITS=$TT_BITS"
fi
REMOTE_SOLVE_ARGS="-tt $TT_FILE -tt-shards $TT_SHARDS_DIR -book $BOOK_FILE -book-depth $BOOK_DEPTH -book-parallel-ply $BOOK_PARALLEL_PLY -book-workers $BOOK_WORKERS -checkpoint-interval $CHECKPOINT_INTERVAL -status $STATUS_FILE -status-interval $STATUS_INTERVAL"
REMOTE_START_CMD="cd ~ && if pgrep -x solve_linux >/dev/null; then echo 'solve_linux is already running.'; pgrep -x solve_linux | head -n 1 > solve_linux.pid; exit 0; fi; setsid -f sh -c \"echo \\\$\\\$ > solve_linux.pid; exec env $REMOTE_ENV ./solve_linux $REMOTE_SOLVE_ARGS\" </dev/null >$REMOTE_LOG 2>&1; sleep 1; echo \"Started solve_linux with pid \$(cat solve_linux.pid)\""
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "$REMOTE_START_CMD"

echo ""
echo "--- Deployment Complete ---"
echo "Project: $PROJECT_ID"
echo "Instance: $INSTANCE_NAME ($MACHINE_TYPE, $ZONE)"
echo "Boot disk: $BOOT_DISK_SIZE $BOOT_DISK_TYPE"
echo "Bucket: gs://$BUCKET_NAME"
echo "TT shards: $TT_SHARDS_DIR"
if [ -n "$TT_BITS" ]; then
    echo "TT bits: $TT_BITS"
fi
echo "Book depth: $BOOK_DEPTH"
echo "Book parallel ply: $BOOK_PARALLEL_PLY"
echo "Book workers: $BOOK_WORKERS"
echo "Checkpoint interval: $CHECKPOINT_INTERVAL"
echo "Status: $STATUS_FILE every $STATUS_INTERVAL"
echo "To monitor progress: gcloud compute ssh $INSTANCE_NAME --project=$PROJECT_ID --zone=$ZONE --command 'tail -f $REMOTE_LOG'"
echo "To watch status: GCP_PROJECT_ID=$PROJECT_ID GCS_BUCKET=$BUCKET_NAME scripts/watch_gcp.sh"
echo "To auto-recover from spot preemption: GCP_PROJECT_ID=$PROJECT_ID GCS_BUCKET=$BUCKET_NAME scripts/recover_gcp.sh"
echo "To download TT shards: gcloud compute scp --recurse $INSTANCE_NAME:~/$TT_SHARDS_DIR . --project=$PROJECT_ID --zone=$ZONE"
echo "To download book: gcloud compute scp $INSTANCE_NAME:~/$BOOK_FILE . --project=$PROJECT_ID --zone=$ZONE"
echo "To download book progress: gcloud compute scp $INSTANCE_NAME:~/$BOOK_FILE.progress.jsonl . --project=$PROJECT_ID --zone=$ZONE"
echo "To download status: gcloud compute scp $INSTANCE_NAME:~/$STATUS_FILE . --project=$PROJECT_ID --zone=$ZONE"
echo "To delete instance: gcloud compute instances delete $INSTANCE_NAME --project=$PROJECT_ID --zone=$ZONE"
