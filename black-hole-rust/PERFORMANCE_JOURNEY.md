# Performance Journey: Black Hole Opening Book Solver

This document chronicles the optimization attempts, benchmarks, and architectural changes made to the Rust solver in worker mode.

---

## Benchmark Baseline (1 State, 1 Thread)
To compare algorithms under clean conditions, we timed the evaluation of exactly one state (index 0) using a single thread.

| Phase / Optimization Step | Solve Time (s) | Nodes Searched | Notes |
| :--- | :--- | :--- | :--- |
| **1. Baseline (Original)** | 118.00s | 503,047,131 | Hot paths locked a mutex per state, cloned state vectors per thread, and had suboptimal move ordering. |
| **2. TT Move Ordering & Thread Tuning** | **93.26s** | 502,426,976 | **Successful (~21.0% speedup)**. Optimized best_move retrieval and removed all mutex locks from the search loop. |
| **3. Empty-Cell Bounds Pruning** | 95.70s | **459,943,725** | **Reverted**. Pruned 43M nodes (8.6%), but bounds calculation overhead exceeded the speed savings. |

---

## 1. What Worked

### A. Transposition Table Move Ordering (Alpha Node `best_move`)
* **Idea**: The original transposition table lookup only extracted `best_move` if the entry was a `NodeType::Beta`. However, `NodeType::Alpha` (fail-low) nodes also store the best move evaluated from that state.
* **Implementation**: We modified the TT retrieval in `minimax.rs` to fetch and use `best_move` from all transposition table entries, regardless of type, if `best_move >= 0`.
* **Result**: Alpha-beta pruning became significantly more efficient in subtrees. NPS increased from **4.26M n/s** to **5.39M n/s**, resulting in the single largest performance jump.

### B. Lock-Free Thread Coordination (Mutex Removal)
* **Idea**: Worker threads locked a shared `book_entries` Mutex on every single state solved to insert the `BookEntry` into the output array. This introduces locking overhead and potential cache line bouncing.
* **Implementation**: Modified `run_worker` in `main.rs` to have each thread store results in a thread-local vector. The workers return their local result list when they are joined, and the main thread merges them in a single fast pass.
* **Result**: Completely removed thread locking contention from the hot path.

### C. Arc State Sharing
* **Idea**: The solver cloned the entire list of tasks/states for each worker thread, creating unnecessary memory allocations and copying.
* **Implementation**: Wrapped the task state vector in an `Arc` so that all threads cheaply clone a reference pointer instead of copying the underlying memory.

### D. Nested Cutoff and Bound Updates
* **Idea**: The `beta <= alpha` cutoff check and `alpha`/`beta` updates were performed on every single loop iteration. Since `alpha`/`beta` only change when `best_score` improves, we can nest these updates and the cutoff check inside the `if score > best_score` (maximizing) or `if score < best_score` (minimizing) blocks.
* **Implementation**: Modified `minimax` loops in `minimax.rs` to only perform updates and cutoff checks when `best_score` is actually updated.
* **Result**: Reduced instruction overhead and branch checks inside the minimax loops for all non-improving moves.

---

## 2. What Didn't Work

### A. Empty-Cell Bounds Pruning (Reverted)
* **Idea**: In Black Hole, 20 pieces are played whose sum is exactly 0. The final score is the sum of pieces that do not border the single empty cell $E$. Thus, the score is always exactly $-1 \times (\text{sum of pieces adjacent to } E)$. We attempted to calculate mathematically guaranteed bounds on the score for each empty cell to prune subtrees early when the score could not beat $\alpha$ or $\beta$.
* **Implementation**: Added dynamic neighbor tracking to the board state and used sorted remaining pieces to compute bounds in `minimax` for plies $\ge 10$.
* **Result**: While it successfully pruned **43 million nodes (8.6% of the tree)**, the CPU time required to dynamically check all candidate empty cells and sum their adjacent pieces at each node introduced more overhead than the time saved from the pruned branches. This caused the solve time to rise from **93.26s** back to **95.70s**. As a result, the bounds pruning was reverted to keep the engine simple and fast.
