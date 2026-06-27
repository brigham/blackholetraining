#!/usr/bin/env bash
set -euo pipefail

# Configuration
PROJECT_ID="${GCP_PROJECT_ID:-your-gcp-project}"
REGION="${GCP_REGION:-us-central1}"
BUCKET_NAME="${GCS_BUCKET:-black-hole-checkpoints-$PROJECT_ID}"
JOB_NAME="black-hole-solve-v4-$(date +%Y%m%d-%H%M%S)"
TOTAL_TASKS="${TOTAL_TASKS:-10000}"
RUN_TASKS="${RUN_TASKS:-$TOTAL_TASKS}"
PARALLELISM="${PARALLELISM:-10}"
MACHINE_TYPE="${MACHINE_TYPE:-e2-standard-8}" # 8 vCPUs, 32 GB RAM
WIN_LOSS="${WIN_LOSS:-false}"

# Determine default memory and TT_BITS based on machine type
if [[ "${MACHINE_TYPE}" == *"highcpu-8"* ]]; then
	if [[ "${MACHINE_TYPE}" == *"c3-highcpu-8"* ]]; then
		MEMORY_MIB="${MEMORY_MIB:-16384}"
		TT_BITS="${TT_BITS:-29}"
	else
		MEMORY_MIB="${MEMORY_MIB:-8192}"
		TT_BITS="${TT_BITS:-28}"
	fi
else
	MEMORY_MIB="${MEMORY_MIB:-32768}"
	TT_BITS="${TT_BITS:-30}"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_DIR"

echo "=== 1. Building solve_v4 for Linux (amd64) ==="
make linux_v4

echo "=== 2. Uploading binary to GCS gs://${BUCKET_NAME}/bin/solve_v4_linux ==="
gcloud storage cp bin/solve_v4_linux "gs://${BUCKET_NAME}/bin/solve_v4_linux"

# Generate Batch Job Config JSON
BATCH_CONFIG_FILE="/tmp/${JOB_NAME}.json"
echo "=== 3. Generating GCP Batch Job Config: ${BATCH_CONFIG_FILE} ==="

cat <<EOF > "${BATCH_CONFIG_FILE}"
{
  "taskGroups": [
    {
      "taskCount": "${RUN_TASKS}",
      "parallelism": "${PARALLELISM}",
      "taskCountPerNode": 1,
      "taskSpec": {
        "runnables": [
          {
            "script": {
              "text": "export TT_BITS=${TT_BITS} && TOKEN=\$(curl -s -H \\"Metadata-Flavor: Google\\" http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token | python3 -c \\"import sys, json; print(json.load(sys.stdin)['access_token'])\\") && curl -s -H \\"Authorization: Bearer \$TOKEN\\" -o /tmp/solve_v4 https://storage.googleapis.com/${BUCKET_NAME}/bin/solve_v4_linux && chmod +x /tmp/solve_v4 && /tmp/solve_v4 --mode=worker --total-tasks=${TOTAL_TASKS} --bucket=${BUCKET_NAME} --win-loss=${WIN_LOSS}"
            }
          }
        ],
        "computeResource": {
          "cpuMilli": "8000",
          "memoryMib": "${MEMORY_MIB}"
        },
        "maxRunDuration": "3600s",
        "maxRetryCount": 3
      }
    }
  ],
  "allocationPolicy": {
    "network": {
      "networkInterfaces": [
        {
          "network": "projects/${PROJECT_ID}/global/networks/default",
          "subnetwork": "projects/${PROJECT_ID}/regions/${REGION}/subnetworks/default",
          "noExternalIpAddress": true
        }
      ]
    },
    "instances": [
      {
        "policy": {
          "machineType": "${MACHINE_TYPE}",
          "provisioningModel": "SPOT"
        }
      }
    ]
  },
  "logsPolicy": {
    "destination": "CLOUD_LOGGING"
  }
}
EOF

echo "=== 4. Submitting GCP Batch Job: ${JOB_NAME} ==="
gcloud batch jobs submit "${JOB_NAME}" \
    --location "${REGION}" \
    --config "${BATCH_CONFIG_FILE}" \
    --project "${PROJECT_ID}"

echo ""
echo "=== Submission Complete ==="
echo "You can check job status using:"
echo "  gcloud batch jobs describe ${JOB_NAME} --location ${REGION} --project ${PROJECT_ID}"
echo ""
echo "Or run the progress aggregator locally:"
echo "  go run ./cmd/solve_v4 --mode=status --bucket=${BUCKET_NAME} --total-tasks=${TOTAL_TASKS}"
echo ""
echo "To view worker logs, check Google Cloud Logging in the GCP Console."
