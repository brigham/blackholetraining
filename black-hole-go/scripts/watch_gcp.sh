#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${GCP_PROJECT_ID:-your-gcp-project}"
ZONE="${GCP_ZONE:-us-central1-a}"
INSTANCE_NAME="${GCP_INSTANCE_NAME:-black-hole-solver}"
BUCKET_NAME="${GCS_BUCKET:-black-hole-checkpoints-$PROJECT_ID}"
STATUS_FILE="${STATUS_FILE:-status_v3.json}"
REMOTE_LOG="${REMOTE_LOG:-solve_v3.log}"
INTERVAL="${WATCH_INTERVAL:-30}"
WATCH_LOGS="${WATCH_LOGS:-0}"

TMP_STATUS="$(mktemp "${TMPDIR:-/tmp}/black-hole-status.XXXXXX")"
TAIL_PID=""
cleanup() {
    rm -f "$TMP_STATUS"
    if [ -n "$TAIL_PID" ]; then
        kill "$TAIL_PID" >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT

if [ "$WATCH_LOGS" = "1" ]; then
    gcloud compute ssh "$INSTANCE_NAME" \
        --project="$PROJECT_ID" \
        --zone="$ZONE" \
        --command "tail -f $REMOTE_LOG" &
    TAIL_PID="$!"
fi

while true; do
    if gsutil cp "gs://$BUCKET_NAME/$STATUS_FILE" "$TMP_STATUS" >/dev/null 2>&1; then
        if command -v jq >/dev/null 2>&1; then
            jq '{
              updated_at: .updated_at,
              phase: .phase,
              elapsed_sec: .elapsed_sec,
              search: {
                nodes: .search.nodes,
                nodes_per_sec: .search.nodes_per_sec,
                interval_nodes_per_sec: .search.interval_nodes_per_sec,
                depth_profile: .search.depth_profile
              },
              memory: .memory,
              tt: .tt,
              book: {
                existing_entries: .book.existing_entries,
                existing_progress: .book.existing_progress,
                written_entries: .book.written_entries,
                written_progress: .book.written_progress,
                entries_written_by_ply: .book.entries_written_by_ply,
                progress_written_by_ply: .book.progress_written_by_ply,
                children_finished_by_ply: .book.children_finished_by_ply,
                progress_reused_by_ply: .book.progress_reused_by_ply,
                current_ply: .book.current_ply,
                current_line: .book.current_line,
                current_move_count: .book.current_move_count,
                active_child_count: .book.active_child_count,
                active_children: .book.active_children,
                slowest_child: .book.slowest_child,
                last_durable_progress_at: .book.last_durable_progress_at
              },
              checkpoint: .checkpoint,
              last_sync: .last_sync,
              last_error: .last_error
            }' "$TMP_STATUS"
        else
            cat "$TMP_STATUS"
        fi
    else
        echo "No status yet at gs://$BUCKET_NAME/$STATUS_FILE"
    fi
    sleep "$INTERVAL"
done
