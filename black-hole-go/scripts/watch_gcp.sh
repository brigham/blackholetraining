#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_DIR"

PROJECT_ID="${GCP_PROJECT_ID:?Set GCP_PROJECT_ID to your Google Cloud project ID}"
ZONE="${GCP_ZONE:-us-central1-a}"
INSTANCE_NAME="${GCP_INSTANCE_NAME:-black-hole-solver}"
BUCKET_NAME="${GCS_BUCKET:-black-hole-checkpoints-$PROJECT_ID}"
STATUS_FILE="${STATUS_FILE:-status_v3.json}"
BOOK_FILE="${BOOK_FILE:-book_v3.jsonl}"
REMOTE_LOG="${REMOTE_LOG:-solve_v3.log}"
INTERVAL="${WATCH_INTERVAL:-30}"
WATCH_LOGS="${WATCH_LOGS:-0}"
WATCH_FORMAT="${WATCH_FORMAT:-human}"
WATCH_STALE_AFTER="${WATCH_STALE_AFTER:-180}"
WATCH_VERIFY_INTERVAL="${WATCH_VERIFY_INTERVAL:-60}"
BOOKVIZ_ADDR="${BOOKVIZ_ADDR:-127.0.0.1:8787}"
BOOKVIZ_DEPTH="${BOOKVIZ_DEPTH:--1}"
BOOKVIZ_BIN="bin/bookviz"

# frontier_total d = number of distinct canonical positions at ply d for the
# 6-row board. A book of depth d is solved by exhaustively solving these ply-d
# frontier positions (the expensive entries); the shallower plies are written
# cheaply at the end. This is the denominator for the book-completion ETA.
# Regenerate by counting distinct CanonicalHash() values per ply if the board
# geometry changes. (Uses a case rather than an associative array so it runs on
# the bash 3.2 that ships with macOS.)
frontier_total() {
    case "$1" in
        0) echo 1 ;;
        1) echo 5 ;;
        2) echo 73 ;;
        3) echo 1333 ;;
        4) echo 23940 ;;
        5) echo 406920 ;;
        6) echo 6505800 ;;
        *) echo "" ;;
    esac
}

# Previous (written_entries, elapsed_sec) sample, for a recent-window rate.
PREV_WRITTEN=""
PREV_ELAPSED=""

# fmt_eta SECONDS -> "Nd Hh Mm" / "Hh Mm" / "Nm"; "n/a" for empty or <= 0.
fmt_eta() {
    awk -v s="${1:-}" 'BEGIN{
        if (s == "" || s+0 <= 0) { print "n/a"; exit }
        s = int(s + 0.5);
        d = int(s/86400); s -= d*86400;
        h = int(s/3600);  s -= h*3600;
        m = int(s/60);
        if (d > 0)      printf "%dd %dh %dm", d, h, m;
        else if (h > 0) printf "%dh %dm", h, m;
        else            printf "%dm", m;
    }'
}

parse_rfc3339_epoch() {
    local value="$1"

    if date -u -j -f "%Y-%m-%dT%H:%M:%SZ" "$value" "+%s" >/dev/null 2>&1; then
        date -u -j -f "%Y-%m-%dT%H:%M:%SZ" "$value" "+%s"
        return 0
    fi

    date -u -d "$value" "+%s" 2>/dev/null
}

fmt_age() {
    awk -v s="${1:-0}" 'BEGIN{
        if (s < 0) s = 0;
        d = int(s/86400); s -= d*86400;
        h = int(s/3600);  s -= h*3600;
        m = int(s/60);
        if (d > 0)      printf "%dd %dh %dm", d, h, m;
        else if (h > 0) printf "%dh %dm", h, m;
        else            printf "%dm", m;
    }'
}

verify_instance_for_stale_status() {
    local age="$1"
    local now="$2"
    local status

    if [ "$((now - LAST_VERIFY_AT))" -lt "$WATCH_VERIFY_INTERVAL" ] && [ -n "$STALE_STATUS_MESSAGE" ]; then
        return 0
    fi

    LAST_VERIFY_AT="$now"
    if status="$(gcloud compute instances describe "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --format='value(status)' 2>/dev/null)"; then
        case "$status" in
            TERMINATED)
                STALE_STATUS_MESSAGE="WARNING: status has not updated for $(fmt_age "$age"); verified VM $INSTANCE_NAME is TERMINATED."
                ;;
            RUNNING)
                STALE_STATUS_MESSAGE="WARNING: status has not updated for $(fmt_age "$age"); verified VM $INSTANCE_NAME is RUNNING. The solver or GCS sync may be stuck."
                ;;
            *)
                STALE_STATUS_MESSAGE="WARNING: status has not updated for $(fmt_age "$age"); verified VM $INSTANCE_NAME status is $status."
                ;;
        esac
    else
        STALE_STATUS_MESSAGE="WARNING: status has not updated for $(fmt_age "$age"); VM $INSTANCE_NAME could not be described in $PROJECT_ID/$ZONE."
    fi
}

update_stale_status_message() {
    local updated_at phase updated_epoch now age

    if [ "$WATCH_STALE_AFTER" -le 0 ]; then
        STALE_STATUS_MESSAGE=""
        return 0
    fi
    if ! command -v jq >/dev/null 2>&1; then
        STALE_STATUS_MESSAGE=""
        return 0
    fi

    updated_at="$(jq -r '.updated_at // empty' "$TMP_STATUS")"
    phase="$(jq -r '.phase // empty' "$TMP_STATUS")"
    if [ -z "$updated_at" ] || [ "$phase" = "complete" ]; then
        STALE_STATUS_MESSAGE=""
        return 0
    fi

    if ! updated_epoch="$(parse_rfc3339_epoch "$updated_at")"; then
        STALE_STATUS_MESSAGE="WARNING: could not parse status updated_at timestamp: $updated_at"
        return 0
    fi

    now="$(date -u "+%s")"
    age=$((now - updated_epoch))
    if [ "$age" -ge "$WATCH_STALE_AFTER" ]; then
        verify_instance_for_stale_status "$age" "$now"
    else
        STALE_STATUS_MESSAGE=""
    fi
}

TMP_STATUS="$(mktemp "${TMPDIR:-/tmp}/black-hole-status.XXXXXX")"
TMP_STATUS_DOWNLOAD="$(mktemp "${TMPDIR:-/tmp}/black-hole-status-download.XXXXXX")"
TMP_STATUS_ERROR="$(mktemp "${TMPDIR:-/tmp}/black-hole-status-error.XXXXXX")"
TMP_VISUAL_DIR=""
TAIL_PID=""
BOOKVIZ_PID=""
BOOK_GENERATION=""
BOOK_PROGRESS_GENERATION=""
LAST_VERIFY_AT=0
STALE_STATUS_MESSAGE=""
cleanup() {
    rm -f "$TMP_STATUS" "$TMP_STATUS_DOWNLOAD" "$TMP_STATUS_ERROR"
    if [ -n "$TAIL_PID" ]; then
        kill "$TAIL_PID" >/dev/null 2>&1 || true
    fi
    if [ -n "$BOOKVIZ_PID" ]; then
        kill "$BOOKVIZ_PID" >/dev/null 2>&1 || true
    fi
    if [ -n "$TMP_VISUAL_DIR" ]; then
        rm -rf "$TMP_VISUAL_DIR"
    fi
}
trap cleanup EXIT

download_status() {
    local dest="$1"
    local source="gs://$BUCKET_NAME/$STATUS_FILE"
    local error

    if ! gsutil cp "$source" "$TMP_STATUS_DOWNLOAD" >/dev/null 2>&1; then
        return 1
    fi

    if command -v jq >/dev/null 2>&1; then
        if ! jq -e . "$TMP_STATUS_DOWNLOAD" >/dev/null 2>"$TMP_STATUS_ERROR"; then
            error="$(tr '\n' ' ' < "$TMP_STATUS_ERROR")"
            echo "Status at $source is not valid JSON yet: $error" >&2
            return 2
        fi
    fi

    cp "$TMP_STATUS_DOWNLOAD" "$dest"
    return 0
}

sync_visual_if_changed() {
    local url="$1"
    local dest="$2"
    local generation_var="$3"
    local generation
    local current

    generation="$(gsutil stat "$url" 2>/dev/null | awk '/Generation:/ { print $2; exit }')"
    if [ -z "$generation" ]; then
        return 0
    fi

    eval "current=\${$generation_var:-}"
    if [ "$generation" = "$current" ] && [ -f "$dest" ]; then
        return 0
    fi

    if gsutil cp "$url" "$dest" >/dev/null 2>&1; then
        eval "$generation_var=\$generation"
        echo "Updated $(basename "$dest") generation $generation"
    fi
}

sync_visual_inputs() {
    download_status "$TMP_VISUAL_DIR/$STATUS_FILE" || true
    sync_visual_if_changed "gs://$BUCKET_NAME/$BOOK_FILE" "$TMP_VISUAL_DIR/$BOOK_FILE" BOOK_GENERATION
    sync_visual_if_changed "gs://$BUCKET_NAME/$BOOK_FILE.progress.jsonl" "$TMP_VISUAL_DIR/$BOOK_FILE.progress.jsonl" BOOK_PROGRESS_GENERATION
}

if [ "$WATCH_LOGS" = "1" ]; then
    gcloud compute ssh "$INSTANCE_NAME" \
        --project="$PROJECT_ID" \
        --zone="$ZONE" \
        --command "tail -f $REMOTE_LOG" &
    TAIL_PID="$!"
fi

if [ "$WATCH_FORMAT" = "visual" ]; then
    TMP_VISUAL_DIR="$(mktemp -d "${TMPDIR:-/tmp}/black-hole-bookviz.XXXXXX")"
    echo "Syncing visualizer inputs into $TMP_VISUAL_DIR"
    sync_visual_inputs
    if [ ! -x "$BOOKVIZ_BIN" ]; then
        echo "Building book visualizer at $BOOKVIZ_BIN"
        make bookviz
    fi
    echo "Starting book visualizer at http://$BOOKVIZ_ADDR"
    "$BOOKVIZ_BIN" \
        -dir "$TMP_VISUAL_DIR" \
        -book "$BOOK_FILE" \
        -status "$STATUS_FILE" \
        -depth "$BOOKVIZ_DEPTH" \
        -addr "$BOOKVIZ_ADDR" &
    BOOKVIZ_PID="$!"
    sleep 1
    if ! kill -0 "$BOOKVIZ_PID" >/dev/null 2>&1; then
        echo "Book visualizer exited during startup."
        exit 1
    fi
    echo "Open http://$BOOKVIZ_ADDR in your browser."
    echo "Refreshing GCS inputs every ${INTERVAL}s. Press Ctrl-C to stop."
    while true; do
        sync_visual_inputs
        if [ -f "$TMP_VISUAL_DIR/$STATUS_FILE" ]; then
            cp "$TMP_VISUAL_DIR/$STATUS_FILE" "$TMP_STATUS"
            update_stale_status_message
            if [ -n "$STALE_STATUS_MESSAGE" ]; then
                echo "$STALE_STATUS_MESSAGE"
            fi
        fi
        sleep "$INTERVAL"
    done
fi

while true; do
    status_download_rc=0
    download_status "$TMP_STATUS" || status_download_rc=$?
    if [ "$status_download_rc" -eq 0 ]; then
        update_stale_status_message
        if command -v jq >/dev/null 2>&1; then
            if [ "$WATCH_FORMAT" = "json" ]; then
                jq '.' "$TMP_STATUS"
                if [ -n "$STALE_STATUS_MESSAGE" ]; then
                    echo "$STALE_STATUS_MESSAGE" >&2
                fi
            else
                # --- Book-completion ETA (frontier-based) ---
                DEPTH="$(jq -r '.book.depth // empty' "$TMP_STATUS")"
                EXISTING="$(jq -r '.book.existing_entries // 0' "$TMP_STATUS")"
                WRITTEN="$(jq -r '.book.written_entries // 0' "$TMP_STATUS")"
                ELAPSED="$(jq -r '.elapsed_sec // 0' "$TMP_STATUS")"
                TOTAL="$(frontier_total "${DEPTH:-none}")"
                if [ -z "$TOTAL" ]; then
                    PROGRESS_TEXT="n/a (book depth '${DEPTH:-?}' not tabulated)"
                    ETA_TEXT="n/a"
                else
                    read -r DONE TOT PCT AVG_ETA REC_ETA <<<"$(awk \
                        -v total="$TOTAL" -v existing="$EXISTING" -v written="$WRITTEN" \
                        -v elapsed="$ELAPSED" -v pw="${PREV_WRITTEN:-}" -v pe="${PREV_ELAPSED:-}" 'BEGIN{
                        done = existing + written;
                        remaining = total - done; if (remaining < 0) remaining = 0;
                        pct = (total > 0) ? done / total * 100 : 0;
                        avg = -1;
                        if (written > 0 && elapsed > 0 && remaining > 0) avg = remaining / (written / elapsed);
                        rec = -1;
                        if (pw != "" && pe != "" && (written - pw) > 0 && (elapsed - pe) > 0 && remaining > 0)
                            rec = remaining / ((written - pw) / (elapsed - pe));
                        printf "%d %d %.1f %.0f %.0f", done, total, pct, avg, rec;
                    }')"
                    : "${DONE:=0}" "${TOT:=1}"
                    if [ "$DONE" -ge "$TOT" ]; then
                        PROGRESS_TEXT="$DONE/$TOT frontier (ply ${DEPTH}) — complete"
                        ETA_TEXT="complete"
                    else
                        PROGRESS_TEXT="$DONE/$TOT frontier (ply ${DEPTH}) = ${PCT}%"
                        ETA_TEXT="$(fmt_eta "$AVG_ETA") avg this run  |  $(fmt_eta "$REC_ETA") recent"
                    fi
                fi
                PREV_WRITTEN="$WRITTEN"
                PREV_ELAPSED="$ELAPSED"

                clear
                jq -r \
                  --arg progress "$PROGRESS_TEXT" \
                  --arg eta "$ETA_TEXT" \
                  '
                  def gb(bytes): (((bytes / 1073741824) * 10 | round / 10 | tostring) + " GiB");
                  def secs(s):
                    if s == null then "n/a"
                    else
                      ((s / 3600 | floor | tostring) + "h " +
                       (((s % 3600) / 60) | floor | tostring) + "m " +
                       ((s % 60) | floor | tostring) + "s")
                    end;
                  def mps(n): if n == null then "n/a" else ((n / 1000000 * 100 | round / 100 | tostring) + "M/s") end;
                  def pct(x): if x == null then "n/a" else ((x * 1000 | round / 10 | tostring) + "%") end;
                  def compact_pct_map(m):
                    if m == null or (m | length) == 0 then "n/a"
                    else m | to_entries | sort_by(.key | tonumber) | map(.key + ":" + pct(.value)) | join(" ")
                    end;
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
                  "  TT: probes \(.search.tt.probes // 0)    hit \(pct(.search.tt.hit_rate))    cutoff \(pct(.search.tt.cutoff_rate))    stores \(.search.tt.stores // 0)",
                  "  TT hit by ply: \(compact_pct_map(.search.tt.hit_rate_by_ply))",
                  "  TT cutoff by ply: \(compact_pct_map(.search.tt.cutoff_rate_by_ply))",
                  "  Depth: \(depth_profile)",
                  "",
                  "Memory / TT",
                  "  Heap: \(gb(.memory.heap_alloc_bytes // 0))    Go sys: \(gb(.memory.sys_bytes // 0))    GC: \(.memory.num_gc // 0)    Goroutines: \(.memory.goroutines // 0)",
                  "  TT entries: \(.tt.size // 0)    Dirty shards: \(.tt.dirty_shards // 0)/\(.tt.shard_count // 0)",
                  "",
                  "Book",
                  "  Depth: \(.book.depth // "n/a")    Entries: existing \(.book.existing_entries // 0), written \(.book.written_entries // 0)",
                  "  Frontier: \($progress)",
                  "  ETA: \($eta)",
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
                if [ -n "$STALE_STATUS_MESSAGE" ]; then
                    echo ""
                    echo "$STALE_STATUS_MESSAGE"
                fi
            fi
        else
            cat "$TMP_STATUS"
            if [ -n "$STALE_STATUS_MESSAGE" ]; then
                echo "$STALE_STATUS_MESSAGE"
            fi
        fi
    elif [ "$status_download_rc" -eq 1 ]; then
        echo "No status yet at gs://$BUCKET_NAME/$STATUS_FILE"
    fi
    sleep "$INTERVAL"
done
