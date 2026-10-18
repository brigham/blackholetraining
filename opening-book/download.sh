#!/usr/bin/env bash
# Download the canonical 6-row opening-book data from GCS.
set -euo pipefail

PROJECT_ID="${GCP_PROJECT_ID:-your-gcp-project}"
BUCKET_NAME="${GCS_BUCKET:-black-hole-checkpoints-$PROJECT_ID}"
BOOK_FILE="${BOOK_FILE:-book_v3.jsonl}"
LOCAL_BOOK_FILE="${LOCAL_BOOK_FILE:-$BOOK_FILE}"
# solve_v4 task results, one GCS prefix per layer: results/ is ply 5 and
# results_ply<N>/ is ply N. RESULTS_PREFIX (one prefix) is still honored.
RESULTS_PREFIXES="${RESULTS_PREFIXES:-${RESULTS_PREFIX:-results results_ply6}}"
GAP_LABELS_PREFIX="${GAP_LABELS_PREFIX:-gap-labels}"

STORE_DIR="$(cd "$(dirname "$0")" && pwd)"
BOOK_SOURCE="gs://$BUCKET_NAME/$BOOK_FILE"
BOOK_DEST="$STORE_DIR/$LOCAL_BOOK_FILE"
PROGRESS_SOURCE="$BOOK_SOURCE.progress.jsonl"
PROGRESS_DEST="$BOOK_DEST.progress.jsonl"
GAP_LABELS_SOURCE="gs://$BUCKET_NAME/$GAP_LABELS_PREFIX"
GAP_LABELS_DEST="$STORE_DIR/gap-labels"
CURRENT_TEMP=""

cleanup() {
  if [[ -n "$CURRENT_TEMP" ]]; then
    rm -f -- "$CURRENT_TEMP"
  fi
}
trap cleanup EXIT

if ! command -v gsutil >/dev/null 2>&1; then
  echo "Error: gsutil not found. Install the Google Cloud SDK and run 'gcloud auth login'." >&2
  exit 1
fi

if ! gsutil -q stat "$BOOK_SOURCE" 2>/dev/null; then
  echo "Error: book not found at $BOOK_SOURCE." >&2
  echo "Check GCS_BUCKET/BOOK_FILE and your Google Cloud authentication." >&2
  exit 1
fi

download_atomically() {
  local source="$1"
  local destination="$2"

  CURRENT_TEMP="$destination.tmp.$$"
  gsutil cp "$source" "$CURRENT_TEMP"
  # Never discard a local file that differs from GCS (e.g. a pre-merged book
  # that already carries the ply-5 layer): move it aside instead.
  if [[ -f "$destination" ]] && ! cmp -s "$CURRENT_TEMP" "$destination"; then
    local backup
    backup="$destination.bak.$(date +%Y%m%d-%H%M%S)"
    mv -- "$destination" "$backup"
    echo "Local $(basename "$destination") differs from GCS; kept it as $backup"
  fi
  mv -f "$CURRENT_TEMP" "$destination"
  CURRENT_TEMP=""
}

echo "Downloading $BOOK_SOURCE -> $BOOK_DEST ..."
download_atomically "$BOOK_SOURCE" "$BOOK_DEST"

if gsutil -q stat "$PROGRESS_SOURCE" 2>/dev/null; then
  echo "Downloading $PROGRESS_SOURCE -> $PROGRESS_DEST ..."
  download_atomically "$PROGRESS_SOURCE" "$PROGRESS_DEST"
fi

# Each layer keeps its own local directory, named after its prefix, so
# task_<i>.json names never collide.
for RESULTS_PREFIX in $RESULTS_PREFIXES; do
  RESULTS_SOURCE="gs://$BUCKET_NAME/$RESULTS_PREFIX"
  RESULTS_DEST="$STORE_DIR/$RESULTS_PREFIX"
  echo "Downloading new task results from $RESULTS_SOURCE/ -> $RESULTS_DEST/ ..."
  mkdir -p "$RESULTS_DEST"
  if gsutil -q stat "$RESULTS_SOURCE/task_0.json" 2>/dev/null \
    || gsutil -q ls "$RESULTS_SOURCE/**" >/dev/null 2>&1; then
    gsutil -m cp -n "$RESULTS_SOURCE/task_*.json" "$RESULTS_DEST/"
    echo "Local task files: $(find "$RESULTS_DEST" -name 'task_*.json' | wc -l | tr -d ' ')"
  else
    echo "No task results found at $RESULTS_SOURCE/."
  fi
done

echo "Downloading gap labels from $GAP_LABELS_SOURCE/ -> $GAP_LABELS_DEST/ ..."
mkdir -p "$GAP_LABELS_DEST"
if gsutil -q ls "$GAP_LABELS_SOURCE/**" >/dev/null 2>&1; then
  gsutil -m cp -n "$GAP_LABELS_SOURCE/*" "$GAP_LABELS_DEST/"
  echo "Local gap label files: $(find "$GAP_LABELS_DEST" -type f | wc -l | tr -d ' ')"
else
  echo "No gap labels found at $GAP_LABELS_SOURCE/."
fi

echo "Opening-book data is current in $STORE_DIR."
