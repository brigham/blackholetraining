#!/usr/bin/env bash
set -euo pipefail

# Launch configuration lives in a committed env file so the exact knobs for a
# run survive a laptop crash / lost shell history. Sourced before the defaults
# below; its ":=" assignments fill gaps without clobbering anything set on the
# command line (CLI env > config file > built-in defaults). Override the path
# with SOLVE_CONFIG=/path ./deploy_gcp.sh; set SOLVE_CONFIG= to skip it.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SOLVE_CONFIG="${SOLVE_CONFIG-$SCRIPT_DIR/solve_v3.env}"
if [ -n "$SOLVE_CONFIG" ] && [ -f "$SOLVE_CONFIG" ]; then
    # shellcheck source=/dev/null
    . "$SOLVE_CONFIG"
fi
cd "$REPO_DIR"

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
LOCAL_SOLVER_BIN="bin/solve_linux"
TERMINATED_INSTANCE_ACTION="${TERMINATED_INSTANCE_ACTION:-start}"
INSTANCE_TERMINATION_ACTION="${INSTANCE_TERMINATION_ACTION:-STOP}"
SPOT_PREEMPTION_NOTICE_DURATION="${SPOT_PREEMPTION_NOTICE_DURATION:-120s}"
ENABLE_PREEMPTION_WATCHER="${ENABLE_PREEMPTION_WATCHER:-1}"
RUNNING_JOB_ACTION="${RUNNING_JOB_ACTION:-prompt}" # prompt, restart, or keep
SAFE_STOP_POLL_INTERVAL="${SAFE_STOP_POLL_INTERVAL:-15}"
SAFE_STOP_TIMEOUT="${SAFE_STOP_TIMEOUT:-3600}"
SHOW_GCP_PRICE="${SHOW_GCP_PRICE:-1}"

print_spot_price_estimate() {
    local price_machine_type="$1"
    local price_region="${ZONE%-*}"
    local machine_info=""
    local guest_cpus=""
    local memory_mb=""
    local access_token=""

    if [ "$SHOW_GCP_PRICE" = "0" ]; then
        return
    fi

    echo "Estimating current public spot compute price for $price_machine_type in $price_region..."

    if ! command -v python3 >/dev/null 2>&1; then
        echo "Price estimate unavailable: python3 is required to parse Cloud Billing Catalog API results."
        return
    fi

    machine_info="$(gcloud compute machine-types describe "$price_machine_type" --project="$PROJECT_ID" --zone="$ZONE" --format='value(guestCpus,memoryMb)' 2>/dev/null || true)"
    guest_cpus="$(printf '%s\n' "$machine_info" | awk '{print $1}')"
    memory_mb="$(printf '%s\n' "$machine_info" | awk '{print $2}')"

    if [ -z "$guest_cpus" ] || [ -z "$memory_mb" ]; then
        echo "Price estimate unavailable: could not read vCPU/RAM for machine type $price_machine_type."
        return
    fi

    access_token="$(gcloud auth print-access-token 2>/dev/null || true)"
    if [ -z "$access_token" ]; then
        echo "Price estimate unavailable: could not get a gcloud access token."
        return
    fi

    PRICE_MACHINE_TYPE="$price_machine_type" \
    PRICE_REGION="$price_region" \
    PRICE_GUEST_CPUS="$guest_cpus" \
    PRICE_MEMORY_MB="$memory_mb" \
    PRICE_ACCESS_TOKEN="$access_token" \
    python3 <<'PY'
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from decimal import Decimal, ROUND_HALF_UP

COMPUTE_ENGINE_SERVICE = "6F81-5844-456A"

machine_type = os.environ["PRICE_MACHINE_TYPE"]
region = os.environ["PRICE_REGION"]
guest_cpus = Decimal(os.environ["PRICE_GUEST_CPUS"])
memory_gib = Decimal(os.environ["PRICE_MEMORY_MB"]) / Decimal(1024)
access_token = os.environ["PRICE_ACCESS_TOKEN"]
machine_family = machine_type.split("-")[0].upper()
family_pattern = re.compile(r"(^|[^A-Z0-9])" + re.escape(machine_family) + r"([^A-Z0-9]|$)")


def money_to_decimal(money):
    units = Decimal(str(money.get("units", "0")))
    nanos = Decimal(str(money.get("nanos", 0))) / Decimal(1_000_000_000)
    return units + nanos


def sku_unit_price(sku):
    pricing_info = sku.get("pricingInfo") or []
    if not pricing_info:
        return None
    expression = (pricing_info[-1].get("pricingExpression") or {})
    tiered_rates = expression.get("tieredRates") or []
    if not tiered_rates:
        return None
    unit_price = money_to_decimal(tiered_rates[0].get("unitPrice") or {})
    display_quantity = Decimal(str(expression.get("displayQuantity") or 1))
    if display_quantity == 0:
        display_quantity = Decimal(1)
    return unit_price / display_quantity


def fetch_compute_skus():
    skus = []
    page_token = ""
    while True:
        query = {
            "currencyCode": "USD",
            "pageSize": "5000",
        }
        if page_token:
            query["pageToken"] = page_token
        url = (
            f"https://cloudbilling.googleapis.com/v1/services/{COMPUTE_ENGINE_SERVICE}/skus?"
            + urllib.parse.urlencode(query)
        )
        request = urllib.request.Request(
            url,
            headers={"Authorization": f"Bearer {access_token}"},
        )
        with urllib.request.urlopen(request, timeout=20) as response:
            payload = json.load(response)
        skus.extend(payload.get("skus") or [])
        page_token = payload.get("nextPageToken") or ""
        if not page_token:
            return skus


def is_family_sku(description):
    upper_description = description.upper()
    if not family_pattern.search(upper_description):
        return False
    exclusions = ("SOLE TENANCY", "CUSTOM", "EXTENDED MEMORY")
    return not any(exclusion in upper_description for exclusion in exclusions)


def find_price(skus, resource_group, keyword):
    matches = []
    for sku in skus:
        category = sku.get("category") or {}
        description = sku.get("description") or ""
        upper_description = description.upper()
        upper_resource_group = (category.get("resourceGroup") or "").upper()
        if region not in (sku.get("serviceRegions") or []):
            continue
        if category.get("resourceFamily") != "Compute":
            continue
        if category.get("usageType") != "Preemptible":
            continue
        if resource_group not in upper_resource_group and keyword not in upper_description:
            continue
        if keyword not in upper_description:
            continue
        if not is_family_sku(description):
            continue
        price = sku_unit_price(sku)
        if price is not None:
            matches.append((description, price))

    matches.sort(key=lambda item: item[0])
    return matches[0] if matches else None


def fmt(value):
    return f"{value.quantize(Decimal('0.0001'), rounding=ROUND_HALF_UP):f}"


try:
    skus = fetch_compute_skus()
except Exception as exc:
    print(f"Price estimate unavailable: Cloud Billing Catalog API request failed ({exc}).")
    sys.exit(0)

core = find_price(skus, "CPU", "CORE")
ram = find_price(skus, "RAM", "RAM")

if core is None or ram is None:
    missing = []
    if core is None:
        missing.append("CPU")
    if ram is None:
        missing.append("RAM")
    print(
        "Price estimate unavailable: could not match "
        + "/".join(missing)
        + f" spot SKUs for {machine_family} in {region}."
    )
    sys.exit(0)

core_description, core_price = core
ram_description, ram_price = ram
hourly = (guest_cpus * core_price) + (memory_gib * ram_price)

print(
    "Estimated public spot compute price: "
    f"${fmt(hourly)}/hour "
    f"({guest_cpus:f} vCPU at ${fmt(core_price)}/vCPU-hour, "
    f"{memory_gib:f} GiB RAM at ${fmt(ram_price)}/GiB-hour)."
)
print("Price estimate excludes boot disk, network, external IP, taxes, credits, and custom contract pricing.")
print(f"Matched SKUs: {core_description}; {ram_description}")
PY
}

create_spot_instance() {
    local machine_type="$1"
    local create_args=(
        "$INSTANCE_NAME"
        --project="$PROJECT_ID"
        --zone="$ZONE"
        --machine-type="$machine_type"
        --provisioning-model=SPOT
        --preemptible
        --instance-termination-action="$INSTANCE_TERMINATION_ACTION"
        --image-family="$IMAGE_FAMILY"
        --image-project="$IMAGE_PROJECT"
        --boot-disk-size="$BOOT_DISK_SIZE"
        --boot-disk-type="$BOOT_DISK_TYPE"
        --scopes=https://www.googleapis.com/auth/cloud-platform
    )

    if [ -n "$SPOT_PREEMPTION_NOTICE_DURATION" ]; then
        echo "Creating Spot VM with ${SPOT_PREEMPTION_NOTICE_DURATION} preemption notice. This requires the gcloud beta component."
        gcloud beta compute instances create "${create_args[@]}" \
            --preemption-notice-duration="$SPOT_PREEMPTION_NOTICE_DURATION"
    else
        gcloud compute instances create "${create_args[@]}"
    fi
}

install_remote_helpers() {
    echo "Installing VM helper scripts..."
    gcloud compute scp \
        scripts/gcp_sync_artifacts.sh \
        scripts/spot_preemption_watcher.sh \
        "$INSTANCE_NAME:~/" \
        --project="$PROJECT_ID" \
        --zone="$ZONE"
    gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "chmod +x ~/gcp_sync_artifacts.sh ~/spot_preemption_watcher.sh"
}

start_remote_preemption_watcher() {
    if [ "$ENABLE_PREEMPTION_WATCHER" != "1" ]; then
        echo "Preemption watcher disabled by ENABLE_PREEMPTION_WATCHER=$ENABLE_PREEMPTION_WATCHER"
        return
    fi

    echo "Starting VM spot preemption watcher..."
    gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "cd ~ && if pgrep -f '[s]pot_preemption_watcher.sh' >/dev/null; then echo 'Preemption watcher is already running.'; else nohup env SOLVER_NAME=solve_linux ./spot_preemption_watcher.sh >/dev/null 2>&1 & echo \$! > spot_preemption_watcher.pid; echo \"Started preemption watcher with pid \$(cat spot_preemption_watcher.pid)\"; fi"
}

echo "--- 1. Ensuring GCS Bucket Exists ($BUCKET_NAME) ---"
if gsutil ls -b "gs://$BUCKET_NAME" >/dev/null 2>&1; then
    echo "Bucket already exists."
else
    echo "Creating bucket..."
    gsutil mb -p "$PROJECT_ID" -l "${GCS_LOCATION:-us-central1}" "gs://$BUCKET_NAME"
fi

echo "--- 2. Building Linux Binary ---"
make linux

echo "--- 3. Creating GCP Spot Instance ($MACHINE_TYPE) ---"
if gcloud compute instances describe "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" >/dev/null 2>&1; then
    INSTANCE_STATUS="$(gcloud compute instances describe "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --format='value(status)')"
    INSTANCE_MACHINE_TYPE="$(gcloud compute instances describe "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --format='value(machineType)' 2>/dev/null || true)"
    INSTANCE_MACHINE_TYPE="${INSTANCE_MACHINE_TYPE##*/}"
    if [ -z "$INSTANCE_MACHINE_TYPE" ]; then
        INSTANCE_MACHINE_TYPE="$MACHINE_TYPE"
    fi
    case "$INSTANCE_STATUS" in
        RUNNING|PROVISIONING|STAGING)
            echo "Instance $INSTANCE_NAME already exists with status $INSTANCE_STATUS. Reusing it."
            ;;
        TERMINATED)
            case "$TERMINATED_INSTANCE_ACTION" in
                start)
                    echo "Instance $INSTANCE_NAME is TERMINATED. Starting it and preserving its boot disk..."
                    print_spot_price_estimate "$INSTANCE_MACHINE_TYPE"
                    gcloud compute instances start "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE"
                    ;;
                recreate)
                    echo "Instance $INSTANCE_NAME is TERMINATED. Deleting and recreating it..."
                    gcloud compute instances delete "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --quiet
                    print_spot_price_estimate "$MACHINE_TYPE"
                    create_spot_instance "$MACHINE_TYPE"
                    ;;
                *)
                    echo "Unsupported TERMINATED_INSTANCE_ACTION=$TERMINATED_INSTANCE_ACTION; use start or recreate."
                    exit 1
                    ;;
            esac
            ;;
        *)
            echo "Instance $INSTANCE_NAME exists with unsupported status $INSTANCE_STATUS. Delete it or set a different GCP_INSTANCE_NAME."
            exit 1
            ;;
    esac
else
    print_spot_price_estimate "$MACHINE_TYPE"
    create_spot_instance "$MACHINE_TYPE"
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

install_remote_helpers
start_remote_preemption_watcher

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
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "cd ~ && GCS_BUCKET=$BUCKET_NAME BOOK_FILE=$BOOK_FILE STATUS_FILE=$STATUS_FILE TT_FILE=$TT_FILE TT_SHARDS_DIR=$TT_SHARDS_DIR ./gcp_sync_artifacts.sh"

echo "--- 4. Initializing Files and Resuming from GCS ---"
# Upload the binary
gcloud compute scp "$LOCAL_SOLVER_BIN" "$INSTANCE_NAME:~/solve_linux" --project="$PROJECT_ID" --zone="$ZONE"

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
