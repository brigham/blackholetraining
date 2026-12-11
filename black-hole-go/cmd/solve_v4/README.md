# solve_v4: Google Cloud Batch Distributed Solver

`solve_v4` is a distributed, horizontally-scalable opening book solver designed to compute the **ply 5** opening book for the 6-row Black Hole game using **Google Cloud Batch** and stateless **Spot VMs**.

---

## Architecture Overview

`solve_v4` replaces the single-machine search of `solve_v3` with a distributed master-worker pattern that achieves near-linear scaling without any complex message queue infrastructure:

1. **Deterministic Indexing**: The worker nodes do not use an active queue broker (like Cloud Pub/Sub or Redis). Because the game tree down to ply 5 is 100% deterministic and takes under 400ms to generate, each worker VM generates the entire list of `406,920` canonical ply 5 states locally. It uses its GCP-assigned task index (`BATCH_TASK_INDEX`) to slice and solve exactly its portion of the work.
   With `--ply=6` the frontier is `6,505,800` canonical ply 6 states (about 5s in Rust, ~620MB peak).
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
./bin/solve_v4 --mode=compile --bucket=my-bucket
```

### 5. Deploy Mode (`--mode=deploy`)
Natively compiles the solver for Linux (amd64), uploads it to your GCS bucket, generates a dynamically sized Batch configuration JSON, and submits the job to Google Cloud Batch.
```bash
# Submit a full job using C3 Spot instances and a 10-VM concurrency cap
./bin/solve_v4 --mode=deploy --project=my-project --bucket=my-bucket --machine-type=c3-highcpu-8 --parallelism=10
```

---

## Deployment & Runbook (GCP)

### Step 1: Submit the Job
Submit the job to GCP using the unified Go binary:
```bash
# Default run (10,173 tasks on e2-standard-8 Spot VMs with 10-VM concurrency)
./bin/solve_v4 --mode=deploy --project=YOUR_PROJECT --bucket=YOUR_BUCKET

# Test run (run only first 100 tasks on c3-highcpu-8 Spot VMs)
./bin/solve_v4 --mode=deploy --project=YOUR_PROJECT --bucket=YOUR_BUCKET --run-tasks=100 --machine-type=c3-highcpu-8
```
This command builds the Linux binary, uploads it to GCS, and queues your job on Google Cloud Batch. Batch automatically provisions Spot VMs, processes your tasks, and shuts them down when done.

The committed `scripts/solve_v4.env` records the solver settings. Supply your
cloud project and result bucket in the environment or use `SOLVE_V4_CONFIG` to
point at a local configuration file:

```bash
GCP_PROJECT_ID=your-project GCS_BUCKET=your-bucket make deploy-v4
```

Environment variables can temporarily override individual settings without
editing the file, such as `SOLVE_V4_PARALLELISM=10 make deploy-v4`.

Use the job ID returned by deployment to describe the run:

```bash
GCP_PROJECT_ID=your-project SOLVE_V4_JOB_ID=your-batch-job make describe-v4
GCS_BUCKET=your-bucket make status-v4
```

### Step 2: Monitor the Run
- **GCP Console**: View task groups, running VMs, and task state in the Google Cloud Batch console.
- **GCP Logging**: Search and filter live worker progress reports in the GCP Logs Explorer.
- **Aggregator CLI**: Run the status command to see global progress:
  ```bash
  ./bin/solve_v4 --mode=status --bucket=YOUR_BUCKET --total-tasks=10173
  ```

### Step 3: Compile and Retrieve the Book
Once the Batch Job reports that all tasks are `SUCCEEDED`:
```bash
./bin/solve_v4 --mode=compile --bucket=YOUR_BUCKET
```
The compiled book will contain the complete solved game tree for plies 0 to 5.

---

## Configuration Variables & Flags

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--mode` | `count` | Execution mode (`count`, `worker`, `compile`, `status`, `deploy`). |
| `--task-index` | `-1` | Task ID to run. If `-1`, falls back to the `BATCH_TASK_INDEX` env var. |
| `--ply` | `5` | Frontier ply the workers solve. Results go to `results/` for ply 5 and `results_ply<N>/` otherwise, so layers never collide (workers skip any task whose result file already exists). |
| `--total-tasks` | `10173` | The total number of partition tasks in the array job. Determines slice size. |
| `--run-tasks` | `-1` | Number of tasks to run (useful to set `100` for testing). Defaults to `--total-tasks`. |
| `--parallelism` | `10` | The maximum number of concurrent VM instances Batch is allowed to allocate. |
| `--machine-type` | `e2-standard-8` | GCE machine type to allocate (`e2-standard-8`, `c3-highcpu-8`, `n2d-highcpu-8`). |
| `--project` | `""` | Google Cloud project ID. Required when submitting a job. |
| `--region` | `us-central1` | Google Cloud region for VM allocation. |
| `--bucket` | `""` | The GCS bucket name to upload results to or download results from. |
| `--local-output` | `""` | Directory to save task output JSON locally. A worker with this set gets no default bucket, so it neither checks nor uploads to GCS unless `--bucket` is given explicitly. |
| `--output` | `../opening-book/book_v4.jsonl` | Output file path for compile mode. |
| `--results-dir` | `../opening-book/<results prefix>` | Shared local task-result store used by compile mode. |
| `--workers` | `0` | Number of concurrent local CPU threads to use. `0` defaults to `runtime.NumCPU()`. |
| `--win-loss` | `false` | If true, solves for Win/Loss/Draw margin `[-1, 1]` instead of exact points. |
