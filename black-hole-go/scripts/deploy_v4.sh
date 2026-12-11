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

: "${SOLVE_V4_PROJECT:?Set SOLVE_V4_PROJECT or GCP_PROJECT_ID before deploying}"
SOLVE_V4_BIN="${SOLVE_V4_BIN:-$REPO_DIR/bin/solve_v4}"
if [[ ! -x "$SOLVE_V4_BIN" ]]; then
    echo "solve_v4 binary not found or not executable: $SOLVE_V4_BIN" >&2
    echo "Run 'make solve_v4' first, or use 'make deploy-v4'." >&2
    exit 1
fi

args=(
    --mode=deploy
    "--ply=${SOLVE_V4_PLY:-5}"
    "--total-tasks=${SOLVE_V4_TOTAL_TASKS:-10173}"
    "--task-offset=${SOLVE_V4_TASK_OFFSET:-0}"
    "--parallelism=${SOLVE_V4_PARALLELISM:-10}"
    "--machine-type=${SOLVE_V4_MACHINE_TYPE:-e2-standard-8}"
)

for setting in PROJECT REGION BUCKET RUN_TASKS; do
    variable="SOLVE_V4_${setting}"
    if [[ -n "${!variable:-}" ]]; then
        # tr rather than ${setting,,}: macOS ships bash 3.2.
        flag="$(printf '%s' "$setting" | tr '[:upper:]_' '[:lower:]-')"
        args+=("--${flag}=${!variable}")
    fi
done

case "${SOLVE_V4_RUST:-0}" in
    1|true|yes) args+=(--rust) ;;
    0|false|no) ;;
    *) echo "SOLVE_V4_RUST must be 0/1, false/true, or no/yes" >&2; exit 1 ;;
esac

case "${SOLVE_V4_WIN_LOSS:-0}" in
    1|true|yes) args+=(--win-loss) ;;
    0|false|no) ;;
    *) echo "SOLVE_V4_WIN_LOSS must be 0/1, false/true, or no/yes" >&2; exit 1 ;;
esac

printf 'Running:'
printf ' %q' "$SOLVE_V4_BIN" "${args[@]}"
printf '\n'

cd "$REPO_DIR"
exec "$SOLVE_V4_BIN" "${args[@]}"
