#!/usr/bin/env bash
# Creates the BigQuery dataset and table for verified model-loss records.
# Requires the `bq` CLI (part of the Google Cloud SDK) and an authenticated account.
set -euo pipefail

PROJECT="${BQ_PROJECT:-your-gcp-project}"
DATASET="${BQ_DATASET:-black_hole}"
TABLE="${BQ_TABLE:-model_losses}"
LOCATION="${BQ_LOCATION:-US}"

echo "Project=$PROJECT Dataset=$DATASET Table=$TABLE Location=$LOCATION"

bq --location="$LOCATION" mk --dataset --description "Black Hole model telemetry" \
  "$PROJECT:$DATASET" || echo "(dataset may already exist)"

bq mk --table "$PROJECT:$DATASET.$TABLE" \
  game_hash:STRING,model_name:STRING,board_rows:INTEGER,sparse_scoring:BOOLEAN,model_player:INTEGER,moves:STRING,human_score:INTEGER,model_score:INTEGER,app_version:STRING,schema_version:INTEGER,client_ts:TIMESTAMP,received_ts:TIMESTAMP,ip_hash:STRING \
  || echo "(table may already exist)"

echo "Done."
