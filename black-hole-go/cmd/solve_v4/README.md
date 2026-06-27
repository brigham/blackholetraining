# solve_v4: Google Cloud Batch Distributed Solver

`solve_v4` is a distributed, horizontally-scalable opening book solver designed to compute the **ply 5** opening book for the 6-row Black Hole game using **Google Cloud Batch** and stateless **Spot VMs**.

---

## Architecture Overview

`solve_v4` replaces the single-machine search of `solve_v3` with a distributed master-worker pattern that achieves near-linear scaling without any complex message queue infrastructure:

1. **Deterministic Indexing**: The worker nodes do not use an active queue broker (like Cloud Pub/Sub or Redis). Because the game tree down to ply 5 is 100% deterministic and takes under 400ms to generate, each worker VM generates the entire list of `406,920` canonical ply 5 states locally. It uses its GCP-assigned task index (`BATCH_TASK_INDEX`) to slice and solve exactly its portion of the work.
2. **Transient Transposition Tables (TT)**: Because two distinct ply 5 canonical board configurations are mathematically disjoint (their pieces are fixed and can never merge into the same state), their search trees have zero overlap. Therefore, workers do not need to share a global TT or checkpoint it. Each worker allocates a transient, lockless TT in RAM, solves its slice, and discards the TT when done.
3. **GCS Storage**: Workers write their finished results to a single JSON file: `gs://<bucket-name>/results/task_<task_idx>.json`. 
4. **Bottom-Up Compilation**: Once all tasks are complete, the compile command merges all chunk files and runs a bottom-up minimax search to reconstruct plies 0 through 4, creating the final self-contained `book_v4.jsonl`.

---

## Command-Line Interface

`solve_v4` supports 4 main execution modes:

### 1. Count Mode (`--mode=count`)
Generates all canonical ply 5 states locally and prints the count. Use this to dry-run and verify the state generator.
```bash
./bin/solve_v4 --mode=count
```

### 2. Worker Mode (`--mode=worker`)
Solves a specific task index slice. This is what Cloud Batch automatically executes inside the VM nodes.
```bash
# Solves task index 42 out of 2000 total tasks and uploads results to GCS
./bin/solve_v4 --mode=worker --task-index=42 --total-tasks=2000 --bucket=my-bucket
```
To run a local worker test without writing to GCS:
```bash
./bin/solve_v4 --mode=worker --task-index=0 --total-tasks=10000 --local-output=./tmp/
```

### 3. Status Mode (`--mode=status`)
Checks GCS to report the aggregate progress of the distributed run.
```bash
./bin/solve_v4 --mode=status --bucket=my-bucket --total-tasks=2000
```
It outputs:
- **Tasks completed / pending / running**.
- **Aggregate nodes searched** across the entire cluster.
- **Global Transposition Table metrics** (combined probe count, hits, and cutoff rate).
- **Average task execution duration**.
- **Estimated core-hours remaining**.

### 4. Compile Mode (`--mode=compile`)
Rsyncs all chunk files from GCS, solves plies 0 to 4 bottom-up, validates that all 406,920 ply 5 entries are accounted for, and outputs the final sorted book.
```bash
./bin/solve_v4 --mode=compile --bucket=my-bucket --output=book_v4.jsonl
```

---

## Deployment & Runbook (GCP)

We provide a deployment script at `scripts/deploy_v4_batch.sh` to automate the GCP Batch setup:

### Step 1: Submit the Job
Run the deployment script from the repository root:
```bash
./scripts/deploy_v4_batch.sh
```
*Overrides can be passed directly as env vars:*
```bash
GCS_BUCKET=my-custom-bucket TOTAL_TASKS=5000 MACHINE_TYPE=c3-highcpu-8 ./scripts/deploy_v4_batch.sh
```
This script will build the Linux binary, upload it to your GCS bucket, and submit a Google Cloud Batch job. Batch will provision a dynamic fleet of Spot VMs, execute the tasks, and shut the VMs down automatically when done.

### Step 2: Monitor the Run
- **GCP Console**: View task groups, running VMs, and task state in the Google Cloud Batch console.
- **GCP Logging**: Search and filter live worker progress reports in the GCP Logs Explorer.
- **Aggregator CLI**: Run the status command to see global progress:
  ```bash
  ./bin/solve_v4 --mode=status --bucket=YOUR_BUCKET --total-tasks=2000
  ```

### Step 3: Compile and Retrieve the Book
Once the Batch Job reports that all tasks are `SUCCEEDED`:
```bash
./bin/solve_v4 --mode=compile --bucket=YOUR_BUCKET --output=book_v4.jsonl
```
The compiled book will contain the complete solved game tree for plies 0 to 5.

---

## Configuration Variables & Flags

| Flag / Env Var | Default | Description |
| :--- | :--- | :--- |
| `--mode` | `count` | Execution mode (`count`, `worker`, `compile`, `status`). |
| `--task-index` | `-1` | Task ID to run. If `-1`, falls back to the `BATCH_TASK_INDEX` env var. |
| `--total-tasks` | `10000` | The total number of partition tasks in the array job. Determines slice size. |
| `RUN_TASKS` | `TOTAL_TASKS` | Environment variable to run only a subset of tasks (e.g., first 100) for testing. |
| `PARALLELISM` | `10` | The maximum number of concurrent VM instances Batch is allowed to allocate. Caps quota usage. |
| `--bucket` | `""` | The GCS bucket name to upload results to or download results from. |
| `--local-output` | `""` | Directory to save task output JSON locally (disables GCS uploads). |
| `--output` | `book_v4.jsonl` | Output file path for compile mode. |
| `--workers` | `0` | Number of concurrent local CPU threads to use. `0` defaults to `runtime.NumCPU()`. |
| `--win-loss` | `false` | If true, solves for Win/Loss/Draw margin `[-1, 1]` instead of exact points. |

