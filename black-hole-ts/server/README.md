# Black Hole telemetry server

A small Cloud Run service that receives game records from the frontend whenever a
human beats the AI, **verifies them by replaying the game against the same model**,
and stores verified games in BigQuery for analysis of model weaknesses.

## Why replay verification

The game is deterministic (the model picks `argmax` over logits, no sampling) and
the board always starts empty, so a game is fully reproducible from
`{ boardRows, sparseScoring, modelName, modelPlayer, moves }` — no seeds needed.

On `POST /losses` the server:

1. Validates the request shape (known model, legal coords, correct move count).
2. Replays the moves. On every turn the model controlled, the recorded move must
   equal the model's `argmax`; human moves only need to be legal.
3. Requires the model to have actually lost.

This makes fabricated "losses" nearly impossible: a fake win would have to be a
genuine line the real model walks into — which is exactly the data we want. CORS
(site origin only) and a per-IP rate limit are cheap secondary defenses.

## Endpoints

- `POST /losses` — body is the `GameRecord` from `src/telemetry.ts`. Returns
  `201 {stored:true}` (verified + inserted), `200 {stored:false}` (duplicate),
  `400` (validation/verification failed), `429` (rate limited).
- `GET /healthz` — liveness probe.

## Local development

```bash
npm install
npm run copy-models      # copies ../src/models/*.ort into ./models
npm test                 # validateShape unit tests
npm run dev              # starts on :8080 (needs ADC for BigQuery)
```

`src/black_hole_game.ts` is a copy of the frontend's; keep it in sync. The arch
handlers in `src/inference.ts` are ported verbatim from `src/modelService.ts`.

## Configuration (env vars)

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `8080` | Listen port |
| `ALLOWED_ORIGIN` | `*` | CORS origin (set to the site URL in prod) |
| `RATE_LIMIT` | `20` | Max requests per IP per minute |
| `IP_SALT` | `black-hole` | Salt for hashing IPs (we never store raw IPs) |
| `MODELS_DIR` | `./models` | Directory holding the `.ort` files |
| `BQ_PROJECT` | `your-gcp-project` | GCP project for BigQuery |
| `BQ_DATASET` | `black_hole` | BigQuery dataset |
| `BQ_TABLE` | `model_losses` | BigQuery table |

## BigQuery setup

```bash
BQ_PROJECT=your-project ./scripts/bq-setup.sh
```

Dedupe key is `game_hash`. Streaming inserts aren't immediately queryable, so the
reliable dedupe is at analysis time:

```sql
SELECT * FROM `black_hole.model_losses`
QUALIFY ROW_NUMBER() OVER (PARTITION BY game_hash ORDER BY received_ts) = 1;
```

## Deploy to Cloud Run

```bash
npm run copy-models
ls -lh models/*.ort
gcloud run deploy black-hole-telemetry \
  --project your-gcp-project \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --set-env-vars ALLOWED_ORIGIN=https://your-site.example
```

`--project` is set explicitly so the service deploys into the same project that
`storage.ts` writes BigQuery to (`your-gcp-project`). Without it, `gcloud` uses
`gcloud config get-value project`, which can silently deploy elsewhere and lead
to cross-project writes.

`server/.gcloudignore` intentionally does not ignore `models/*.ort`; Cloud Run
source deploys need those files uploaded so Docker can `COPY models ./models`.

The Cloud Run service account needs `roles/bigquery.dataEditor` (insert) and
`roles/bigquery.jobUser` (the dedupe query) on `your-gcp-project`.

After deploy, build the frontend with `VITE_TELEMETRY_URL` set to the service URL:

```bash
VITE_TELEMETRY_URL=https://black-hole-telemetry-...run.app/losses npm run build
```
