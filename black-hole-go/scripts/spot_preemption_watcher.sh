#!/usr/bin/env bash
set -euo pipefail

SOLVER_NAME="${SOLVER_NAME:-solve_linux}"
POLL_TIMEOUT="${PREEMPTION_WATCH_TIMEOUT:-60}"
SHUTDOWN_WAIT="${PREEMPTION_SHUTDOWN_WAIT:-110}"
LOG_FILE="${PREEMPTION_WATCHER_LOG:-$HOME/preemption_watcher.log}"
METADATA_URL="http://metadata.google.internal/computeMetadata/v1/instance/preempted"

log() {
    printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$LOG_FILE"
}

signal_solver() {
    local elapsed=0

    log "spot preemption notice observed; sending SIGTERM to $SOLVER_NAME"
    while pgrep -x "$SOLVER_NAME" >/dev/null 2>&1; do
        pkill -TERM -x "$SOLVER_NAME" || true
        if [ "$elapsed" -ge "$SHUTDOWN_WAIT" ]; then
            log "$SOLVER_NAME still running after ${SHUTDOWN_WAIT}s; leaving remaining shutdown to Compute Engine"
            return 0
        fi
        sleep 5
        elapsed=$((elapsed + 5))
    done
    log "$SOLVER_NAME exited after preemption SIGTERM"
}

log "starting spot preemption watcher for $SOLVER_NAME"
while true; do
    value="$(curl -fsS -H 'Metadata-Flavor: Google' "$METADATA_URL" 2>/dev/null || true)"
    case "$value" in
        TRUE|true)
            signal_solver
            exit 0
            ;;
    esac

    value="$(curl -fsS -H 'Metadata-Flavor: Google' "${METADATA_URL}?wait_for_change=true&timeout_sec=${POLL_TIMEOUT}" 2>/dev/null || true)"
    case "$value" in
        TRUE|true)
            signal_solver
            exit 0
            ;;
        *)
            sleep 1
            ;;
    esac
done
