#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SOLVE_V4_CONFIG="${SOLVE_V4_CONFIG-$SCRIPT_DIR/solve_v4.env}"

if [[ -n "$SOLVE_V4_CONFIG" ]]; then
    if [[ ! -f "$SOLVE_V4_CONFIG" ]]; then
        echo "solve_v4 config not found: $SOLVE_V4_CONFIG" >&2
        exit 1
    fi
    # shellcheck source=/dev/null
    source "$SOLVE_V4_CONFIG"
fi

print_and_run() {
    printf 'Running:'
    printf ' %q' "$@"
    printf '\n'
    exec "$@"
}

case "${1:-}" in
    describe)
        : "${SOLVE_V4_JOB_ID:?Set SOLVE_V4_JOB_ID in $SOLVE_V4_CONFIG}"
        : "${SOLVE_V4_REGION:?Set SOLVE_V4_REGION in $SOLVE_V4_CONFIG}"
        : "${SOLVE_V4_PROJECT:?Set SOLVE_V4_PROJECT in $SOLVE_V4_CONFIG}"
        GCLOUD_BIN="${GCLOUD_BIN:-gcloud}"
        print_and_run "$GCLOUD_BIN" batch jobs describe "$SOLVE_V4_JOB_ID" \
            "--location=$SOLVE_V4_REGION" \
            "--project=$SOLVE_V4_PROJECT"
        ;;
    status)
        : "${SOLVE_V4_BUCKET:?Set SOLVE_V4_BUCKET in $SOLVE_V4_CONFIG}"
        SOLVE_V4_BIN="${SOLVE_V4_BIN:-$REPO_DIR/bin/solve_v4}"
        if [[ ! -x "$SOLVE_V4_BIN" ]]; then
            echo "solve_v4 binary not found or not executable: $SOLVE_V4_BIN" >&2
            echo "Run 'make solve_v4' first." >&2
            exit 1
        fi
        cd "$REPO_DIR"
        print_and_run "$SOLVE_V4_BIN" --mode=status \
            "--ply=${SOLVE_V4_PLY:-5}" \
            "--total-tasks=${SOLVE_V4_TOTAL_TASKS:-10173}" \
            "--bucket=$SOLVE_V4_BUCKET"
        ;;
    *)
        echo "Usage: $0 {describe|status}" >&2
        exit 2
        ;;
esac
