#!/usr/bin/env bash
# Download the latest opening book from GCS into black-hole-ts/artifacts.
#
# The book is produced by the Go solver running on GCP (see
# black-hole-go/scripts/deploy_gcp.sh) and lives at
# gs://$GCS_BUCKET/$BOOK_FILE. It is downloaded to artifacts/$DEST_FILE, which
# is the input the split step expects, so the usual refresh is:
#
#   npm run book:download         # pull the latest book into artifacts/
#   npm run split:solver6-book    # split it into public/books/solver6
#
# The book above is complete through ply 4. The ply-5 layer is produced
# incrementally by solve_v4 as one JSON file per partition task, written to
# gs://$GCS_BUCKET/$RESULTS_PREFIX/task_*.json (see black-hole-go/cmd/solve_v4).
# Those per-task files are downloaded into artifacts/$RESULTS_DIR/ and merged
# into the shards by the split step. Each task file is immutable once written,
# so we only fetch files we don't already have locally (gsutil cp -n) rather
# than re-checking every object.
#
# Configuration (env vars, matching the Go deploy/watch scripts):
#   GCP_PROJECT_ID  GCP project              (default: your-gcp-project)
#   GCS_BUCKET      bucket name              (default: black-hole-checkpoints-$GCP_PROJECT_ID)
#   BOOK_FILE       object name in bucket    (default: book_v3.jsonl)
#   DEST_FILE       local book filename      (default: solver6_book.jsonl)
#   RESULTS_PREFIX  ply-5 results prefix     (default: results)
#   RESULTS_DIR     local ply-5 results dir  (default: solver6_results)
set -euo pipefail

PROJECT_ID="${GCP_PROJECT_ID:-your-gcp-project}"
BUCKET_NAME="${GCS_BUCKET:-black-hole-checkpoints-$PROJECT_ID}"
BOOK_FILE="${BOOK_FILE:-book_v3.jsonl}"
DEST_FILE="${DEST_FILE:-solver6_book.jsonl}"
RESULTS_PREFIX="${RESULTS_PREFIX:-results}"
RESULTS_DIR="${RESULTS_DIR:-solver6_results}"

ARTIFACTS_DIR="$(cd "$(dirname "$0")/.." && pwd)/artifacts"
SOURCE="gs://$BUCKET_NAME/$BOOK_FILE"
DEST="$ARTIFACTS_DIR/$DEST_FILE"
RESULTS_SOURCE="gs://$BUCKET_NAME/$RESULTS_PREFIX"
RESULTS_DEST="$ARTIFACTS_DIR/$RESULTS_DIR"

if ! command -v gsutil >/dev/null 2>&1; then
  echo "Error: gsutil not found. Install the Google Cloud SDK and run 'gcloud auth login'." >&2
  exit 1
fi

if ! gsutil -q stat "$SOURCE" 2>/dev/null; then
  echo "Error: book not found at $SOURCE." >&2
  echo "Check GCS_BUCKET/BOOK_FILE, and that you're authenticated ('gcloud auth login')." >&2
  exit 1
fi

mkdir -p "$ARTIFACTS_DIR"

echo "Downloading $SOURCE -> $DEST ..."
# Download to a temp file first so an interrupted transfer never clobbers an
# existing good book; rename is atomic on the same filesystem.
TMP_DEST="$DEST.tmp.$$"
trap 'rm -f "$TMP_DEST"' EXIT
gsutil cp "$SOURCE" "$TMP_DEST"
mv -f "$TMP_DEST" "$DEST"
trap - EXIT

echo "Downloading new ply-5 task results from $RESULTS_SOURCE/ -> $RESULTS_DEST/ ..."
mkdir -p "$RESULTS_DEST"
# -n (no-clobber) skips any task file already present locally, so reruns only
# pull newly produced partitions. -m parallelises the (potentially large) fetch.
# Tolerate an empty results prefix so an early run with no ply-5 data yet still
# succeeds (book stays ply 0-4 until the first task file lands).
if gsutil -q stat "$RESULTS_SOURCE/task_0.json" 2>/dev/null \
  || gsutil -q ls "$RESULTS_SOURCE/**" >/dev/null 2>&1; then
  gsutil -m cp -n "$RESULTS_SOURCE/task_*.json" "$RESULTS_DEST/"
  echo "Local ply-5 task files: $(find "$RESULTS_DEST" -name 'task_*.json' | wc -l | tr -d ' ')"
else
  echo "No ply-5 task results found yet at $RESULTS_SOURCE/ (book will stay ply 0-4)."
fi

echo "Done."
ls -la "$DEST"
echo "Next: npm run split:solver6-book"
