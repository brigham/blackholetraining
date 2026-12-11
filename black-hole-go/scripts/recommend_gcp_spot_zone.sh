#!/usr/bin/env bash
set -euo pipefail

# Ask Compute Engine Capacity Advisor which zone currently looks best for a
# Spot VM request. The result is advisory, not a capacity reservation.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOLVE_CONFIG="${SOLVE_CONFIG-$SCRIPT_DIR/solve_v3.env}"
if [ -n "$SOLVE_CONFIG" ] && [ -f "$SOLVE_CONFIG" ]; then
    # shellcheck source=/dev/null
    . "$SOLVE_CONFIG"
fi

PROJECT_ID="${GCP_PROJECT_ID:?Set GCP_PROJECT_ID to your Google Cloud project ID}"
DEFAULT_ZONE="${GCP_ZONE:-us-central1-a}"
REGION="${GCP_REGION:-${DEFAULT_ZONE%-*}}"
MACHINE_TYPES="${GCP_MACHINE_TYPES:-${GCP_MACHINE_TYPE:-c3-highcpu-88}}"
SIZE="${SPOT_CAPACITY_SIZE:-1}"
TARGET_DISTRIBUTION_SHAPE="${SPOT_TARGET_DISTRIBUTION_SHAPE:-ANY_SINGLE_ZONE}"
ZONES="${GCP_ZONES:-}"
OUTPUT_FORMAT="${SPOT_CAPACITY_OUTPUT:-human}" # human, export, or json

if ! command -v gcloud >/dev/null 2>&1; then
    echo "gcloud is required." >&2
    exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
    echo "python3 is required to parse Capacity Advisor results." >&2
    exit 1
fi

capacity_args=(
    beta compute advice capacity
    --project="$PROJECT_ID"
    --provisioning-model=SPOT
    --instance-selection-machine-types="$MACHINE_TYPES"
    --target-distribution-shape="$TARGET_DISTRIBUTION_SHAPE"
    --size="$SIZE"
    --format=json
)

if [ -n "$ZONES" ]; then
    capacity_args+=(--zones="$ZONES")
else
    capacity_args+=(--region="$REGION")
fi

if ! response="$(gcloud "${capacity_args[@]}")"; then
    echo "Capacity Advisor request failed. This command uses gcloud beta and requires compute.advice.capacity permission." >&2
    exit 1
fi

SPOT_CAPACITY_RESPONSE="$response" \
SPOT_CAPACITY_OUTPUT="$OUTPUT_FORMAT" \
SPOT_CAPACITY_PROJECT="$PROJECT_ID" \
SPOT_CAPACITY_REGION="$REGION" \
SPOT_CAPACITY_ZONES="$ZONES" \
SPOT_CAPACITY_MACHINE_TYPES="$MACHINE_TYPES" \
SPOT_CAPACITY_SIZE="$SIZE" \
python3 <<'PY'
import json
import os
import sys


def zone_name(zone_url):
    return zone_url.rstrip("/").split("/")[-1]


def uptime_seconds(value):
    if value is None:
        return -1
    text = str(value)
    if text.endswith("s"):
        text = text[:-1]
    try:
        return int(float(text))
    except ValueError:
        return -1


def fmt_score(value):
    if value is None:
        return "n/a"
    return f"{float(value):.3g}"


try:
    payload = json.loads(os.environ["SPOT_CAPACITY_RESPONSE"])
except json.JSONDecodeError as exc:
    raise SystemExit(f"Capacity Advisor returned invalid JSON: {exc}")

recommendations = payload.get("recommendations") or []
if not recommendations:
    raise SystemExit("Capacity Advisor returned no recommendations.")

candidates = []
for recommendation_index, recommendation in enumerate(recommendations):
    scores = recommendation.get("scores") or {}
    obtainability = scores.get("obtainability")
    estimated_uptime = scores.get("estimatedUptime")
    for shard_index, shard in enumerate(recommendation.get("shards") or []):
        zone = zone_name(shard.get("zone", ""))
        if not zone:
            continue
        instance_count = int(shard.get("instanceCount") or 0)
        candidates.append(
            {
                "zone": zone,
                "machine_type": shard.get("machineType", ""),
                "instance_count": instance_count,
                "obtainability": obtainability,
                "estimated_uptime": estimated_uptime,
                "recommendation_index": recommendation_index,
                "shard_index": shard_index,
            }
        )

if not candidates:
    raise SystemExit("Capacity Advisor returned recommendations without zone shards.")

candidates.sort(
    key=lambda item: (
        float(item["obtainability"] or 0),
        uptime_seconds(item["estimated_uptime"]),
        item["instance_count"],
    ),
    reverse=True,
)
best = candidates[0]
output = os.environ["SPOT_CAPACITY_OUTPUT"]
if output not in {"human", "export", "json"}:
    print(f"Unsupported SPOT_CAPACITY_OUTPUT={output}; use human, export, or json.", file=sys.stderr)
    sys.exit(1)

if output == "json":
    print(json.dumps({"best": best, "candidates": candidates}, indent=2, sort_keys=True))
elif output == "export":
    print(f"export GCP_ZONE={best['zone']}")
else:
    location = os.environ["SPOT_CAPACITY_ZONES"] or os.environ["SPOT_CAPACITY_REGION"]
    print(
        "Best current Spot zone: "
        f"{best['zone']} "
        f"(machine={best['machine_type']}, "
        f"obtainability={fmt_score(best['obtainability'])}, "
        f"estimated_uptime={best['estimated_uptime'] or 'n/a'}, "
        f"instances={best['instance_count']})"
    )
    print(
        "Request: "
        f"project={os.environ['SPOT_CAPACITY_PROJECT']} "
        f"location={location} "
        f"machine_types={os.environ['SPOT_CAPACITY_MACHINE_TYPES']} "
        f"size={os.environ['SPOT_CAPACITY_SIZE']}"
    )
    print(f"export GCP_ZONE={best['zone']}")
PY
