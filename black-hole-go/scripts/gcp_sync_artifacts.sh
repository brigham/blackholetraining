#!/usr/bin/env bash
set -euo pipefail

BUCKET_NAME="${GCS_BUCKET:?GCS_BUCKET is required}"
TT_FILE="${TT_FILE:-tt_v3.bin}"
TT_SHARDS_DIR="${TT_SHARDS_DIR:-tt_v3_shards}"
BOOK_FILE="${BOOK_FILE:-book_v3.jsonl}"
STATUS_FILE="${STATUS_FILE:-status_v3.json}"
ALLOW_STALE_VM_ARTIFACT_UPLOAD="${ALLOW_STALE_VM_ARTIFACT_UPLOAD:-0}"
REMOTE_STATUS_TMP=""

cleanup() {
    if [ -n "$REMOTE_STATUS_TMP" ]; then
        rm -f "$REMOTE_STATUS_TMP"
    fi
}
trap cleanup EXIT

status_epoch() {
    local path="$1"

    python3 - "$path" <<'PY'
import datetime
import json
import sys

with open(sys.argv[1], "rb") as handle:
    updated_at = json.load(handle).get("updated_at", "")
if not updated_at:
    raise SystemExit("missing updated_at")
dt = datetime.datetime.fromisoformat(updated_at.replace("Z", "+00:00"))
print(f"{dt.timestamp():.6f}")
PY
}

vm_artifacts_are_fresh_enough() {
    local local_epoch remote_epoch

    if [ "$ALLOW_STALE_VM_ARTIFACT_UPLOAD" = "1" ]; then
        echo "ALLOW_STALE_VM_ARTIFACT_UPLOAD=1; preserving VM artifacts without freshness check."
        return 0
    fi

    if ! gsutil ls "gs://$BUCKET_NAME/$STATUS_FILE" >/dev/null 2>&1; then
        echo "No remote $STATUS_FILE found; preserving VM artifacts."
        return 0
    fi

    if [ ! -f "$STATUS_FILE" ]; then
        echo "Remote $STATUS_FILE exists but VM has no local $STATUS_FILE; skipping VM artifact preservation." >&2
        return 1
    fi

    REMOTE_STATUS_TMP="$(mktemp "${TMPDIR:-/tmp}/black-hole-remote-status.XXXXXX")"
    if ! gsutil cp "gs://$BUCKET_NAME/$STATUS_FILE" "$REMOTE_STATUS_TMP" >/dev/null 2>&1; then
        echo "Could not download remote $STATUS_FILE for freshness check; skipping VM artifact preservation." >&2
        return 1
    fi

    if ! local_epoch="$(status_epoch "$STATUS_FILE")"; then
        echo "Could not read local $STATUS_FILE updated_at; skipping VM artifact preservation." >&2
        return 1
    fi
    if ! remote_epoch="$(status_epoch "$REMOTE_STATUS_TMP")"; then
        echo "Could not read remote $STATUS_FILE updated_at; skipping VM artifact preservation." >&2
        return 1
    fi

    python3 - "$local_epoch" "$remote_epoch" <<'PY'
import sys

local_epoch = float(sys.argv[1])
remote_epoch = float(sys.argv[2])
if local_epoch < remote_epoch:
    raise SystemExit(1)
PY
}

validate_json() {
    local path="$1"

    python3 - "$path" <<'PY'
import json
import sys

with open(sys.argv[1], "rb") as handle:
    data = handle.read()
if b"\0" in data:
    raise SystemExit("contains NUL bytes")
json.loads(data)
PY
}

validate_jsonl() {
    local path="$1"

    python3 - "$path" <<'PY'
import json
import sys

path = sys.argv[1]
with open(path, "rb") as handle:
    for line_number, line in enumerate(handle, 1):
        if b"\0" in line:
            raise SystemExit(f"line {line_number} contains NUL bytes")
        if not line.strip():
            raise SystemExit(f"line {line_number} is empty")
        try:
            json.loads(line)
        except Exception as exc:
            raise SystemExit(f"line {line_number} is invalid JSON: {exc}")
PY
}

upload_file() {
    local path="$1"
    local object="${2:-$1}"

    if [ ! -f "$path" ]; then
        return 0
    fi

    case "$path" in
        *.jsonl)
            if ! validate_jsonl "$path"; then
                echo "Skipping corrupt JSONL artifact: $path" >&2
                return 0
            fi
            ;;
        *.json)
            if ! validate_json "$path"; then
                echo "Skipping corrupt JSON artifact: $path" >&2
                return 0
            fi
            ;;
    esac

    gsutil cp "$path" "gs://$BUCKET_NAME/$object"
}

if ! vm_artifacts_are_fresh_enough; then
    echo "VM artifacts are older than the bucket, or freshness could not be proven; restore from GCS instead." >&2
    exit 0
fi

upload_file "$BOOK_FILE"
upload_file "$BOOK_FILE.progress.jsonl"
upload_file "$STATUS_FILE"
upload_file "$TT_FILE"

if [ -d "$TT_SHARDS_DIR" ]; then
    gsutil -m rsync -r "$TT_SHARDS_DIR" "gs://$BUCKET_NAME/$TT_SHARDS_DIR"
fi
