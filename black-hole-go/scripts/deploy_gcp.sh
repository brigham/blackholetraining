#!/usr/bin/env bash
set -euo pipefail

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-blackhole}"
ZONE="${GCP_ZONE:-us-central1-a}"
INSTANCE_NAME="${GCP_INSTANCE_NAME:-black-hole-solver}"
MACHINE_TYPE="${GCP_MACHINE_TYPE:-c3-highcpu-88}" # 88 vCPU
IMAGE_FAMILY="${GCP_IMAGE_FAMILY:-ubuntu-2204-lts}"
IMAGE_PROJECT="${GCP_IMAGE_PROJECT:-ubuntu-os-cloud}"
BUCKET_NAME="${GCS_BUCKET:-black-hole-checkpoints-$PROJECT_ID}"
TT_FILE="${TT_FILE:-tt_v3.bin}"
BOOK_FILE="${BOOK_FILE:-book_v3.jsonl}"
BOOK_DEPTH="${BOOK_DEPTH:-4}"
REMOTE_LOG="${REMOTE_LOG:-solve_v3.log}"

echo "--- 1. Ensuring GCS Bucket Exists ($BUCKET_NAME) ---"
if gsutil -p "$PROJECT_ID" ls -b "gs://$BUCKET_NAME" >/dev/null 2>&1; then
    echo "Bucket already exists."
else
    echo "Creating bucket..."
    gsutil -p "$PROJECT_ID" mb -l "${GCS_LOCATION:-us-central1}" "gs://$BUCKET_NAME"
fi

echo "--- 2. Building Linux Binary ---"
GOOS=linux GOARCH=amd64 go build -o solve_linux ./cmd/solve_v3

echo "--- 3. Creating GCP Spot Instance ($MACHINE_TYPE) ---"
# Check if instance already exists
if gcloud compute instances describe "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" >/dev/null 2>&1; then
    echo "Instance $INSTANCE_NAME already exists. Skipping creation."
else
    gcloud compute instances create "$INSTANCE_NAME" \
        --project="$PROJECT_ID" \
        --zone="$ZONE" \
        --machine-type="$MACHINE_TYPE" \
        --provisioning-model=SPOT \
        --preemptible \
        --image-family="$IMAGE_FAMILY" \
        --image-project="$IMAGE_PROJECT" \
        --scopes=https://www.googleapis.com/auth/cloud-platform
fi

# Wait a few seconds for SSH to be ready
echo "Waiting for instance to initialize..."
sleep 15

echo "--- 4. Initializing Files and Resuming from GCS ---"
# Upload the binary
gcloud compute scp solve_linux "$INSTANCE_NAME:~/" --project="$PROJECT_ID" --zone="$ZONE"

# Try to pull latest checkpoint/book from GCS onto the VM.
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "gsutil cp gs://$BUCKET_NAME/$TT_FILE ~/$TT_FILE || echo 'No remote TT checkpoint found, starting fresh.'"
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "gsutil cp gs://$BUCKET_NAME/$BOOK_FILE ~/$BOOK_FILE || echo 'No remote opening book found, starting fresh.'"

# Also upload local artifacts if present to seed the VM.
if [ -f "$TT_FILE" ]; then
    echo "Uploading local $TT_FILE to seed search..."
    gcloud compute scp "$TT_FILE" "$INSTANCE_NAME:~/" --project="$PROJECT_ID" --zone="$ZONE"
fi
if [ -f "$BOOK_FILE" ]; then
    echo "Uploading local $BOOK_FILE to seed opening book..."
    gcloud compute scp "$BOOK_FILE" "$INSTANCE_NAME:~/" --project="$PROJECT_ID" --zone="$ZONE"
fi

echo "--- 5. Starting Search in Background ---"
# GCS_BUCKET tells solve_v3 where to sync checkpoints and the opening book.
gcloud compute ssh "$INSTANCE_NAME" --project="$PROJECT_ID" --zone="$ZONE" --command "export GCS_BUCKET=$BUCKET_NAME && nohup ./solve_linux -tt $TT_FILE -book $BOOK_FILE -book-depth $BOOK_DEPTH > $REMOTE_LOG 2>&1 &"

echo ""
echo "--- Deployment Complete ---"
echo "Project: $PROJECT_ID"
echo "Instance: $INSTANCE_NAME ($MACHINE_TYPE, $ZONE)"
echo "Bucket: gs://$BUCKET_NAME"
echo "Book depth: $BOOK_DEPTH"
echo "To monitor progress: gcloud compute ssh $INSTANCE_NAME --project=$PROJECT_ID --zone=$ZONE --command 'tail -f $REMOTE_LOG'"
echo "To download TT: gcloud compute scp $INSTANCE_NAME:~/$TT_FILE . --project=$PROJECT_ID --zone=$ZONE"
echo "To download book: gcloud compute scp $INSTANCE_NAME:~/$BOOK_FILE . --project=$PROJECT_ID --zone=$ZONE"
echo "To delete instance: gcloud compute instances delete $INSTANCE_NAME --project=$PROJECT_ID --zone=$ZONE"
