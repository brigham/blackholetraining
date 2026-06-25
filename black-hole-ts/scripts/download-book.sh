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
# Configuration (env vars, matching the Go deploy/watch scripts):
#   GCP_PROJECT_ID  GCP project           (default: your-gcp-project)
#   GCS_BUCKET      bucket name           (default: black-hole-checkpoints-$GCP_PROJECT_ID)
#   BOOK_FILE       object name in bucket (default: book_v3.jsonl)
#   DEST_FILE       local filename        (default: solver6_book.jsonl)
set -euo pipefail

PROJECT_ID="${GCP_PROJECT_ID:-your-gcp-project}"
BUCKET_NAME="${GCS_BUCKET:-black-hole-checkpoints-$PROJECT_ID}"
BOOK_FILE="${BOOK_FILE:-book_v3.jsonl}"
DEST_FILE="${DEST_FILE:-solver6_book.jsonl}"

ARTIFACTS_DIR="$(cd "$(dirname "$0")/.." && pwd)/artifacts"
SOURCE="gs://$BUCKET_NAME/$BOOK_FILE"
DEST="$ARTIFACTS_DIR/$DEST_FILE"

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

echo "Done."
ls -la "$DEST"
echo "Next: npm run split:solver6-book"
