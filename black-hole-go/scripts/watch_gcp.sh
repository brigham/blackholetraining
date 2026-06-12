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
WATCH_FORMAT="${WATCH_FORMAT:-human}"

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
            if [ "$WATCH_FORMAT" = "json" ]; then
                jq '.' "$TMP_STATUS"
            else
                clear
                jq -r '
                  def gb(bytes): (((bytes / 1073741824) * 10 | round / 10 | tostring) + " GiB");
                  def secs(s):
                    if s == null then "n/a"
                    else
                      ((s / 3600 | floor | tostring) + "h " +
                       (((s % 3600) / 60) | floor | tostring) + "m " +
                       ((s % 60) | floor | tostring) + "s")
                    end;
                  def mps(n): if n == null then "n/a" else ((n / 1000000 * 100 | round / 100 | tostring) + "M/s") end;
                  def compact_map(m):
                    if m == null or (m | length) == 0 then "{}"
                    else m | to_entries | sort_by(.key | tonumber) | map(.key + ":" + (.value | tostring)) | join(" ")
                    end;
                  def depth_profile:
                    if .search.depth_profile == null then ""
                    else .search.depth_profile | map((.depth | tostring) + ":" + (.nodes | tostring)) | join(" ")
                    end;
                  "Black Hole Solver",
                  "=================",
                  "Updated: \(.updated_at)    Started: \(.started_at)",
                  "Phase: \(.phase)    Elapsed: \(secs(.elapsed_sec))    Host: \(.hostname // "n/a")    PID: \(.pid // "n/a")",
                  (if .last_error then "ERROR: \(.last_error)" else "Errors: none" end),
                  "",
                  "Search",
                  "  Nodes: \(.search.nodes // 0)    Lifetime: \(mps(.search.nodes_per_sec))    Recent: \(mps(.search.interval_nodes_per_sec))",
                  "  Depth: \(depth_profile)",
                  "",
                  "Memory / TT",
                  "  Heap: \(gb(.memory.heap_alloc_bytes // 0))    Go sys: \(gb(.memory.sys_bytes // 0))    GC: \(.memory.num_gc // 0)    Goroutines: \(.memory.goroutines // 0)",
                  "  TT entries: \(.tt.size // 0)    Dirty shards: \(.tt.dirty_shards // 0)/\(.tt.shard_count // 0)",
                  "",
                  "Book",
                  "  Depth: \(.book.depth // "n/a")    Entries: existing \(.book.existing_entries // 0), written \(.book.written_entries // 0)",
                  "  Progress: existing \(.book.existing_progress // 0), written \(.book.written_progress // 0), reused \(compact_map(.book.progress_reused_by_ply))",
                  "  Progress by ply: \(compact_map(.book.progress_written_by_ply))",
                  "  Children done by ply: \(compact_map(.book.children_finished_by_ply))",
                  "  Current ply: \(.book.current_ply // "n/a")    Current line: \((.book.current_line // []) | @json)    Moves: \(.book.current_move_count // 0)",
                  "  Active children: \(.book.active_child_count // 0)    Last durable progress: \(.book.last_durable_progress_at // "none")",
                  (if .book.slowest_child then
                    "  Slowest child: ply \(.book.slowest_child.ply), line \((.book.slowest_child.line // []) | @json), move \(.book.slowest_child.move), duration \((.book.slowest_child.duration_millis / 1000 | floor))s, score \(.book.slowest_child.score)"
                  else
                    "  Slowest child: n/a"
                  end),
                  "",
                  "Checkpoint / Sync",
                  "  Checkpoint: \(.checkpoint.label // "none")    saved shards \(.checkpoint.shards_saved // 0)/\(.checkpoint.shards_checked // 0)    entries \(.checkpoint.entries_saved // 0)    duration \(.checkpoint.duration_millis // 0)ms",
                  (if .checkpoint.error then "  Checkpoint error: \(.checkpoint.error)" else "  Checkpoint error: none" end),
                  "  Last sync: \(.last_sync.path // "none") -> \(.last_sync.destination // "n/a")    duration \(.last_sync.duration_millis // 0)ms",
                  (if .last_sync.error then "  Sync error: \(.last_sync.error)" else "  Sync error: none" end)
                ' "$TMP_STATUS"
            fi
        else
            cat "$TMP_STATUS"
        fi
    else
        echo "No status yet at gs://$BUCKET_NAME/$STATUS_FILE"
    fi
    sleep "$INTERVAL"
done
