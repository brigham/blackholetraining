#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ID="${GCP_PROJECT_ID:?Set GCP_PROJECT_ID to your Google Cloud project ID}"
ZONE="${GCP_ZONE:-us-central1-a}"
INSTANCE_NAME="${GCP_INSTANCE_NAME:-black-hole-solver}"
POLL_INTERVAL="${RECOVER_POLL_INTERVAL:-60}"
RECOVER_ONCE="${RECOVER_ONCE:-0}"
DEPLOY_SCRIPT="${DEPLOY_SCRIPT:-$SCRIPT_DIR/deploy_gcp.sh}"

deploy() {
    echo "Running deploy/recovery..."
    RUNNING_JOB_ACTION=keep "$DEPLOY_SCRIPT"
}

check_once() {
    local status
    if ! status="$(gcloud compute instances describe "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --format='value(status)' 2>/dev/null)"; then
        echo "Instance $INSTANCE_NAME does not exist or cannot be described; recreating."
        deploy
        return
    fi

    case "$status" in
        RUNNING)
            echo "Instance $INSTANCE_NAME is RUNNING; checking solver process."
            if gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "pgrep -x solve_linux >/dev/null" >/dev/null 2>&1; then
                echo "solve_linux is running."
            else
                echo "Instance is running but solve_linux is not; restarting solver from checkpoints."
                deploy
            fi
            ;;
        TERMINATED)
            echo "Instance $INSTANCE_NAME is TERMINATED; starting it and resuming from preserved disk/checkpoints."
            deploy
            ;;
        PROVISIONING|STAGING|STOPPING|SUSPENDING)
            echo "Instance $INSTANCE_NAME is $status; waiting."
            ;;
        *)
            echo "Instance $INSTANCE_NAME has unsupported status $status; not taking action."
            return 1
            ;;
    esac
}

while true; do
    check_once
    if [ "$RECOVER_ONCE" = "1" ]; then
        break
    fi
    sleep "$POLL_INTERVAL"
done
