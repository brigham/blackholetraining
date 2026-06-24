#!/usr/bin/env bash
set -euo pipefail

BUCKET_NAME="${GCS_BUCKET:?GCS_BUCKET is required}"
TT_FILE="${TT_FILE:-tt_v3.bin}"
TT_SHARDS_DIR="${TT_SHARDS_DIR:-tt_v3_shards}"
BOOK_FILE="${BOOK_FILE:-book_v3.jsonl}"
STATUS_FILE="${STATUS_FILE:-status_v3.json}"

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

upload_file "$BOOK_FILE"
upload_file "$BOOK_FILE.progress.jsonl"
upload_file "$STATUS_FILE"
upload_file "$TT_FILE"

if [ -d "$TT_SHARDS_DIR" ]; then
    gsutil -m rsync -r "$TT_SHARDS_DIR" "gs://$BUCKET_NAME/$TT_SHARDS_DIR"
fi
