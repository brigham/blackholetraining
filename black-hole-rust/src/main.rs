mod board;
mod tables;
mod minimax;
mod opening_book;

use std::collections::{HashSet, HashMap};
use std::io::{Write, BufWriter};
use std::sync::atomic::{Ordering, AtomicUsize};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use clap::Parser;

use board::{Board, CELL_COUNT};
use minimax::{
    TranspositionTable, SearchStats, evaluate_moves, reset_stats,
    NODES, NODES_AT_DEPTH, TT_PROBES_AT_DEPTH, TT_HITS_AT_DEPTH, TT_CUTOFFS_AT_DEPTH, MoveScore
};

const GIT_COMMIT: &str = env!("GIT_COMMIT");

#[derive(Parser, Debug)]
#[command(name = "solve_v4", about = "Black Hole Opening Book Solver")]
struct Args {
    #[arg(long, default_value = "count")]
    mode: String,

    #[arg(long, default_value_t = -1)]
    task_index: i32,

    #[arg(long, default_value_t = 10173)]
    total_tasks: usize,

    /// Ply of the book frontier layer that workers solve.
    #[arg(long, default_value_t = 5)]
    ply: u8,

    #[arg(long, default_value = "")]
    bucket: String,

    #[arg(long, default_value = "")]
    local_output: String,

    #[arg(long, default_value = "book_v4.jsonl")]
    output: String,

    #[arg(long, default_value_t = 0)]
    workers: usize,

    #[arg(long, default_value_t = false)]
    win_loss: bool,

    // Deploy specific flags
    #[arg(long, default_value = "")]
    project: String,

    #[arg(long, default_value = "us-central1")]
    region: String,

    #[arg(long, default_value_t = 10)]
    parallelism: usize,

    #[arg(long, default_value_t = -1)]
    run_tasks: i32,

    #[arg(long, default_value = "e2-standard-8")]
    machine_type: String,

    // Query specific flags
    #[arg(long, default_value = "")]
    moves: String,

    #[arg(long, default_value = "")]
    book_path: String,

    #[arg(long)]
    no_book: bool,

    #[arg(long)]
    shuffle: bool,

    #[arg(long, default_value_t = 0)]
    seed: u64,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct BookEntry {
    pub version: i32,
    pub hash: String,
    pub ply: i8,
    pub next_move: i8,
    pub score: i16,
    pub best_move: i8,
    pub moves: Vec<MoveScore>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<Vec<i8>>,
    pub cells: [i8; 21],
    pub use_win_loss: bool,
}

#[derive(Clone, Debug, serde::Deserialize)]
pub struct DaemonQuery {
    pub moves: String,
    #[serde(default)]
    pub seed: Option<u64>,
    #[serde(default)]
    pub shuffle: Option<bool>,
    #[serde(default)]
    pub win_loss: Option<bool>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct TaskResult {
    pub task_index: usize,
    pub nodes: u64,
    pub tt_probes: u64,
    pub tt_hits: u64,
    pub tt_cutoffs: u64,
    pub elapsed_seconds: f64,
    pub entries: Vec<BookEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ply: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
}

fn main() {
    let mut args = Args::parse();

    if args.ply < 1 || args.ply as usize >= CELL_COUNT {
        eprintln!("Invalid --ply {}", args.ply);
        std::process::exit(1);
    }

    // Default GCS bucket based on project ID. A worker writing to
    // --local-output never touches GCS, so it gets no default bucket.
    if args.bucket.is_empty() && !args.project.is_empty() && !(args.mode == "worker" && !args.local_output.is_empty()) {
        args.bucket = format!("black-hole-checkpoints-{}", args.project);
    }

    let mut task_idx = args.task_index;
    if task_idx == -1 {
        if let Ok(val) = std::env::var("BATCH_TASK_INDEX") {
            if let Ok(parsed) = val.parse::<i32>() {
                task_idx = parsed;
            }
        }
    }

    match args.mode.as_str() {
        "debug" => {
            run_debug();
        }
        "count" => {
            let start = Instant::now();
            println!("Generating all canonical ply {} states...", args.ply);
            let states = generate_all_states(args.ply);
            println!("Generated {} states in {:?}", states.len(), start.elapsed());
        }
        "worker" => {
            run_worker(
                args.ply,
                task_idx,
                args.total_tasks,
                &args.bucket,
                &args.local_output,
                args.workers,
                args.win_loss,
            );
        }
        "compile" => {
            run_compile(args.ply, &args.bucket, &args.output, args.win_loss);
        }
        "status" => {
            run_status(args.ply, &args.bucket, args.total_tasks);
        }
        "deploy" => {
            let run_t = if args.run_tasks == -1 { args.total_tasks as i32 } else { args.run_tasks };
            run_deploy(
                args.ply,
                &args.project,
                &args.region,
                &args.bucket,
                &args.machine_type,
                args.total_tasks,
                run_t,
                args.parallelism,
                args.win_loss,
            );
        }
        "query" => {
            run_query(
                &args.moves,
                &args.book_path,
                !args.no_book,
                args.win_loss,
                args.shuffle,
                args.seed,
              );
        }
        "daemon" => {
            run_daemon(
                &args.book_path,
                !args.no_book,
                args.win_loss,
                args.shuffle,
            );
        }
        _ => {
            eprintln!("Unknown mode: {}", args.mode);
            std::process::exit(1);
        }
    }
}

fn run_query(
    moves_str: &str,
    book_path_str: &str,
    use_book: bool,
    win_loss: bool,
    shuffle: bool,
    seed: u64,
) {
    let mut board = Board::new();
    if !moves_str.is_empty() {
        for m_str in moves_str.split(',') {
            if let Ok(m) = m_str.trim().parse::<i8>() {
                if m >= 0 && m < 21 {
                    board.play(m);
                } else {
                    eprintln!("Invalid move: {}", m);
                    std::process::exit(1);
                }
            } else {
                eprintln!("Failed to parse move: {}", m_str);
                std::process::exit(1);
            }
        }
    }

    if use_book && !book_path_str.is_empty() {
        let path = std::path::Path::new(book_path_str);
        if path.is_file() {
            match opening_book::OpeningBook::load(path) {
                Ok(book) => {
                    if let Some((selected_move, score)) = book.choose_move(&board, win_loss, shuffle, seed) {
                        let result = serde_json::json!({
                            "move": selected_move,
                            "score": score,
                            "source": "book"
                        });
                        println!("{}", serde_json::to_string(&result).unwrap());
                        return;
                    }
                }
                Err(e) => {
                    eprintln!("Warning: Failed to load opening book: {}", e);
                }
            }
        }
    }

    let tt_size = configured_tt_size("query");
    let tt = TranspositionTable::new(tt_size);
    let mut stats = SearchStats::new();

    let scores = evaluate_moves(&mut board, win_loss, &mut stats, &tt);

    let maximizing = board.next_move > 0;
    let mut best_score = if maximizing { -1000 } else { 1000 };
    let mut best_moves = Vec::new();

    for ms in scores {
        if maximizing {
            if ms.score > best_score {
                best_score = ms.score;
                best_moves.clear();
                best_moves.push(ms.move_idx);
            } else if ms.score == best_score {
                best_moves.push(ms.move_idx);
            }
        } else {
            if ms.score < best_score {
                best_score = ms.score;
                best_moves.clear();
                best_moves.push(ms.move_idx);
            } else if ms.score == best_score {
                best_moves.push(ms.move_idx);
            }
        }
    }

    if best_moves.is_empty() {
        eprintln!("Error: No valid moves found");
        std::process::exit(1);
    }

    let selected_move = if shuffle {
        let mut rng = opening_book::SimpleRng::with_seed(seed);
        rng.choose(&best_moves).unwrap()
    } else {
        *best_moves.iter().min().unwrap()
    };

    let result = serde_json::json!({
        "move": selected_move,
        "score": best_score,
        "source": "search"
    });
    println!("{}", serde_json::to_string(&result).unwrap());
}

fn run_daemon(
    book_path_str: &str,
    use_book: bool,
    default_win_loss: bool,
    default_shuffle: bool,
) {
    use std::io::{BufRead, Write};

    // Load book once at startup
    let book = if use_book && !book_path_str.is_empty() {
        let path = std::path::Path::new(book_path_str);
        if path.is_file() {
            match opening_book::OpeningBook::load(path) {
                Ok(b) => Some(b),
                Err(e) => {
                    eprintln!("Warning: Failed to load opening book: {}", e);
                    None
                }
            }
        } else {
            None
        }
    } else {
        None
    };

    let tt_size = configured_tt_size("query");
    let tt = TranspositionTable::new(tt_size);
    let mut stats = SearchStats::new();

    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    let mut line_buf = String::new();
    let mut reader = stdin.lock();

    while reader.read_line(&mut line_buf).unwrap_or(0) > 0 {
        let trimmed = line_buf.trim();
        if trimmed.is_empty() {
            line_buf.clear();
            continue;
        }

        let query: DaemonQuery = match serde_json::from_str(trimmed) {
            Ok(q) => q,
            Err(e) => {
                let err_res = serde_json::json!({
                    "error": format!("Invalid JSON: {}", e)
                });
                let _ = writeln!(stdout, "{}", serde_json::to_string(&err_res).unwrap());
                let _ = stdout.flush();
                line_buf.clear();
                continue;
            }
        };

        // Parse moves
        let mut board = Board::new();
        let mut valid = true;
        if !query.moves.is_empty() {
            for m_str in query.moves.split(',') {
                if let Ok(m) = m_str.trim().parse::<i8>() {
                    if m >= 0 && m < 21 {
                        board.play(m);
                    } else {
                        valid = false;
                        break;
                    }
                } else {
                    valid = false;
                    break;
                }
            }
        }

        if !valid {
            let err_res = serde_json::json!({
                "error": "Invalid moves string"
            });
            let _ = writeln!(stdout, "{}", serde_json::to_string(&err_res).unwrap());
            let _ = stdout.flush();
            line_buf.clear();
            continue;
        }

        let win_loss = query.win_loss.unwrap_or(default_win_loss);
        let shuffle = query.shuffle.unwrap_or(default_shuffle);
        let seed = query.seed.unwrap_or(0);

        // 1. Try opening book
        let mut found_in_book = false;
        if let Some(ref b) = book {
            if let Some((selected_move, score)) = b.choose_move(&board, win_loss, shuffle, seed) {
                let result = serde_json::json!({
                    "move": selected_move,
                    "score": score,
                    "source": "book"
                });
                let _ = writeln!(stdout, "{}", serde_json::to_string(&result).unwrap());
                let _ = stdout.flush();
                found_in_book = true;
            }
        }

        if found_in_book {
            line_buf.clear();
            continue;
        }

        // 2. Minimax search fallback
        reset_stats();
        stats = SearchStats::new();
        let scores = evaluate_moves(&mut board, win_loss, &mut stats, &tt);

        let maximizing = board.next_move > 0;
        let mut best_score = if maximizing { -1000 } else { 1000 };
        let mut best_moves = Vec::new();

        for ms in scores {
            if maximizing {
                if ms.score > best_score {
                    best_score = ms.score;
                    best_moves.clear();
                    best_moves.push(ms.move_idx);
                } else if ms.score == best_score {
                    best_moves.push(ms.move_idx);
                }
            } else {
                if ms.score < best_score {
                    best_score = ms.score;
                    best_moves.clear();
                    best_moves.push(ms.move_idx);
                } else if ms.score == best_score {
                    best_moves.push(ms.move_idx);
                }
            }
        }

        if best_moves.is_empty() {
            let err_res = serde_json::json!({
                "error": "No valid moves found"
            });
            let _ = writeln!(stdout, "{}", serde_json::to_string(&err_res).unwrap());
            let _ = stdout.flush();
            line_buf.clear();
            continue;
        }

        let selected_move = if shuffle {
            let mut rng = opening_book::SimpleRng::with_seed(seed);
            rng.choose(&best_moves).unwrap()
        } else {
            *best_moves.iter().min().unwrap()
        };

        let result = serde_json::json!({
            "move": selected_move,
            "score": best_score,
            "source": "search"
        });
        let _ = writeln!(stdout, "{}", serde_json::to_string(&result).unwrap());
        let _ = stdout.flush();

        line_buf.clear();
    }
}


/// GCS (and local) directory holding task results for a frontier ply. Ply 5
/// keeps the historical "results" prefix; other plies get their own prefix so
/// a worker never mistakes another layer's task_<i>.json for its own result.
/// Must match resultsPrefix in black-hole-go/cmd/solve_v4.
fn results_prefix(ply: u8) -> String {
    if ply == 5 {
        "results".to_string()
    } else {
        format!("results_ply{}", ply)
    }
}

fn generate_all_states(ply: u8) -> Vec<Vec<i8>> {
    let mut board = Board::new();
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    let mut current_line = Vec::with_capacity(ply as usize);

    fn dfs(
        ply: u8,
        board: &mut Board,
        line: &mut Vec<i8>,
        seen: &mut HashSet<u64>,
        result: &mut Vec<Vec<i8>>,
    ) {
        if board.filled == ply {
            let h = board.canonical_hash();
            if seen.insert(h) {
                result.push(line.clone());
            }
            return;
        }
        for i in 0..CELL_COUNT {
            if board.cells[i] == 0 {
                board.play(i as i8);
                line.push(i as i8);
                dfs(ply, board, line, seen, result);
                line.pop();
                board.undo();
            }
        }
    }

    dfs(ply, &mut board, &mut current_line, &mut seen, &mut result);

    struct SortedState {
        hash: u64,
        line: Vec<i8>,
    }
    let mut sorted: Vec<SortedState> = result
        .into_iter()
        .map(|line| {
            let mut b = Board::new();
            for &m in &line {
                b.play(m);
            }
            SortedState {
                hash: b.canonical_hash(),
                line,
            }
        })
        .collect();

    sorted.sort_by(|a, b| a.hash.cmp(&b.hash));

    sorted.into_iter().map(|s| s.line).collect()
}

fn configured_tt_size(mode: &str) -> usize {
    let mut bits = if mode == "query" { 20 } else { 28 };
    if let Ok(raw) = std::env::var("TT_BITS") {
        if let Ok(parsed) = raw.parse::<u32>() {
            if parsed >= 10 && parsed <= 32 {
                bits = parsed;
            }
        }
    }
    1 << bits
}

fn run_worker(
    ply: u8,
    task_idx: i32,
    total_tasks: usize,
    bucket: &str,
    local_dir: &str,
    num_workers: usize,
    win_loss: bool,
) {
    if task_idx < 0 || task_idx as usize >= total_tasks {
        eprintln!("Invalid task index {} (total tasks: {})", task_idx, total_tasks);
        std::process::exit(1);
    }

    let task_idx_usize = task_idx as usize;

    if !bucket.is_empty() {
        let remote_path = format!("{}/task_{}.json", results_prefix(ply), task_idx);
        if gcs_file_exists(bucket, &remote_path) {
            println!("Task {}: Result file already exists in GCS. Skipping.", task_idx);
            return;
        }
    }

    let start_time = Instant::now();
    let all_states = generate_all_states(ply);
    let total_states = all_states.len();

    let chunk_size = (total_states + total_tasks - 1) / total_tasks;
    let start_idx = task_idx_usize * chunk_size;
    let mut end_idx = start_idx + chunk_size;
    if end_idx > total_states {
        end_idx = total_states;
    }

    if start_idx >= total_states {
        println!("Task index {} has no states to process. Exiting.", task_idx);
        return;
    }

    let task_states = &all_states[start_idx..end_idx];
    let num_positions = task_states.len();
    println!("Task {}: Processing {} states (indices {} to {})", task_idx, num_positions, start_idx, end_idx - 1);

    let workers_count = if num_workers == 0 {
        std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1)
    } else {
        num_workers
    };
    println!("Task {}: Using {} threads", task_idx, workers_count);

    let tt_size = configured_tt_size("worker");
    let tt = Arc::new(TranspositionTable::new(tt_size));
    reset_stats();

    let next_job = Arc::new(AtomicUsize::new(0));
    let task_states_arc = Arc::new(task_states.to_vec());
    let completed = Arc::new(AtomicUsize::new(0));
    let last_report = Arc::new(Mutex::new(Instant::now()));
    let report_period = std::time::Duration::from_secs(15);

    let mut handles = Vec::with_capacity(workers_count);

    for _ in 0..workers_count {
        let task_states = Arc::clone(&task_states_arc);
        let next_job = Arc::clone(&next_job);
        let completed = Arc::clone(&completed);
        let last_report = Arc::clone(&last_report);
        let tt = Arc::clone(&tt);

        let handle = std::thread::spawn(move || {
            let mut local_results = Vec::new();
            let mut worker_board;
            let mut stats = SearchStats::new();

            loop {
                let j_idx = next_job.fetch_add(1, Ordering::SeqCst);
                if j_idx >= num_positions {
                    break;
                }

                let line = &task_states[j_idx];
                worker_board = Board::new();
                for &move_idx in line {
                    worker_board.play(move_idx);
                }

                let scores = evaluate_moves(&mut worker_board, win_loss, &mut stats, &tt);

                let mut best_move = -1i8;
                let maximizing = worker_board.next_move > 0;
                let mut best_score = if maximizing { -1000 } else { 1000 };

                let mut move_scores = Vec::with_capacity(scores.len());
                for ms in scores {
                    move_scores.push(MoveScore {
                        move_idx: ms.move_idx,
                        score: ms.score,
                    });
                    if maximizing {
                        if ms.score > best_score {
                            best_score = ms.score;
                            best_move = ms.move_idx;
                        }
                    } else {
                        if ms.score < best_score {
                            best_score = ms.score;
                            best_move = ms.move_idx;
                        }
                    }
                }

                let entry = BookEntry {
                    version: 1,
                    hash: format!("{:016x}", worker_board.canonical_hash()),
                    ply: worker_board.filled as i8,
                    next_move: worker_board.next_move,
                    score: best_score,
                    best_move,
                    moves: move_scores,
                    line: Some(line.clone()),
                    cells: worker_board.cells,
                    use_win_loss: win_loss,
                };

                local_results.push((j_idx, entry));

                let compl = completed.fetch_add(1, Ordering::SeqCst) + 1;
                let total_nodes = NODES.load(Ordering::Relaxed);

                {
                    let mut report_lock = last_report.lock().unwrap();
                    if report_lock.elapsed() >= report_period {
                        *report_lock = Instant::now();
                        let mut probes = 0;
                        let mut hits = 0;
                        for i in 0..22 {
                            probes += TT_PROBES_AT_DEPTH[i].load(Ordering::Relaxed);
                            hits += TT_HITS_AT_DEPTH[i].load(Ordering::Relaxed);
                        }
                        let hit_rate = if probes > 0 { hits as f64 / probes as f64 } else { 0.0 };
                        let elapsed = start_time.elapsed().as_secs_f64();
                        let nps = if elapsed > 0.0 { total_nodes as f64 / elapsed } else { 0.0 };

                        let msg = format!(
                            "Task {}: Completed {}/{} positions ({:.1}%). Nodes: {} ({:.2}M n/s). TT Hit Rate: {:.1}%",
                            task_idx, compl, num_positions, (compl as f64 * 100.0) / (num_positions as f64),
                            total_nodes, nps / 1_000_000.0, hit_rate * 100.0
                        );
                        log_json(&serde_json::json!({
                            "severity": "INFO",
                            "message": msg,
                            "task_index": task_idx,
                            "completed": compl,
                            "total": num_positions,
                            "percent": (compl as f64 * 100.0) / (num_positions as f64),
                            "nodes": total_nodes,
                            "nps": nps,
                            "tt_hit_rate": hit_rate
                        }));
                    }
                }
            }
            stats.flush();
            local_results
        });
        handles.push(handle);
    }

    let mut final_entries_opt = vec![None; num_positions];
    for h in handles {
        let local_results = h.join().unwrap();
        for (j_idx, entry) in local_results {
            final_entries_opt[j_idx] = Some(entry);
        }
    }
    let final_entries = final_entries_opt.into_iter().map(|e| e.unwrap()).collect::<Vec<_>>();

    let elapsed = start_time.elapsed();
    let total_nodes = NODES.load(Ordering::Relaxed);
    let mut probes = 0;
    let mut hits = 0;
    let mut cutoffs = 0;
    for i in 0..22 {
        let p = TT_PROBES_AT_DEPTH[i].load(Ordering::Relaxed);
        let h = TT_HITS_AT_DEPTH[i].load(Ordering::Relaxed);
        let c = TT_CUTOFFS_AT_DEPTH[i].load(Ordering::Relaxed);
        let n = NODES_AT_DEPTH[i].load(Ordering::Relaxed);
        if p > 0 || n > 0 {
            println!("Depth {}: Nodes={}, Probes={}, Hits={}, Cutoffs={}", i, n, p, h, c);
        }
        probes += p;
        hits += h;
        cutoffs += c;
    }
    let hit_rate = if probes > 0 { hits as f64 / probes as f64 } else { 0.0 };

    let msg_final = format!(
        "Task {} finished! Solved {} positions in {:?}. Total Nodes: {}. TT Probes: {}, Hits: {} ({:.1}%)",
        task_idx, num_positions, elapsed, total_nodes, probes, hits, hit_rate * 100.0
    );
    log_json(&serde_json::json!({
        "severity": "INFO",
        "message": msg_final,
        "task_index": task_idx,
        "completed": num_positions,
        "total": num_positions,
        "percent": 100.0,
        "nodes": total_nodes,
        "elapsed_sec": elapsed.as_secs_f64(),
        "tt_probes": probes,
        "tt_hits": hits,
        "tt_hit_rate": hit_rate
    }));

    let result = TaskResult {
        task_index: task_idx_usize,
        nodes: total_nodes,
        tt_probes: probes,
        tt_hits: hits,
        tt_cutoffs: cutoffs,
        elapsed_seconds: elapsed.as_secs_f64(),
        entries: final_entries,
        ply: Some(ply),
        provenance: Some("rust".to_string()),
        commit: Some(GIT_COMMIT.to_string()),
    };

    let filename = format!("task_{}.json", task_idx);
    let local_path = if !local_dir.is_empty() {
        std::fs::create_dir_all(local_dir).unwrap();
        std::path::Path::new(local_dir).join(&filename)
    } else {
        std::path::PathBuf::from(&filename)
    };

    let file = std::fs::File::create(&local_path).unwrap();
    serde_json::to_writer(file, &result).unwrap();

    if !bucket.is_empty() {
        let dest = format!("{}/{}", results_prefix(ply), filename);
        println!("Task {}: Syncing {} to GCS gs://{}/{}...", task_idx, filename, bucket, dest);
        if let Err(e) = upload_to_gcs(bucket, local_path.to_str().unwrap(), &dest) {
            eprintln!("GCS Sync Error: {}", e);
            std::process::exit(1);
        }
        let _ = std::fs::remove_file(local_path);
    }
}

fn run_compile(ply: u8, bucket: &str, out_file: &str, win_loss: bool) {
    println!("Starting compilation of opening book. Output target: {}", out_file);

    let prefix = results_prefix(ply);
    let src = format!("gs://{}/{}/", bucket, prefix);
    let local_cache = if ply == 5 { "tmp_results".to_string() } else { format!("tmp_results_ply{}", ply) };
    let local_cache = local_cache.as_str();
    let _ = std::fs::create_dir_all(local_cache);

    if !bucket.is_empty() {
        println!("Downloading results from GCS {}...", src);
        let dest_dir = format!("{}/", local_cache);
        
        let status = std::process::Command::new("gcloud")
            .args(&["storage", "rsync", "-r", &src, &dest_dir])
            .status();
            
        let mut success = false;
        if let Ok(s) = status {
            if s.success() {
                success = true;
            }
        }
        
        if !success {
            println!("gcloud rsync failed. Trying gsutil...");
            let gsutil_status = std::process::Command::new("gsutil")
                .args(&["-m", "rsync", "-r", &src, &dest_dir])
                .status();
            if let Err(e) = gsutil_status {
                eprintln!("Failed to sync GCS bucket: {}", e);
                std::process::exit(1);
            } else if let Ok(s) = gsutil_status {
                if !s.success() {
                    eprintln!("Failed to sync GCS bucket: {:?}", s);
                    std::process::exit(1);
                }
            }
        }
    } else {
        println!("No GCS bucket provided. Assuming result JSON files are in ./{}/", prefix);
    }

    let search_dir = if !bucket.is_empty() { local_cache } else { prefix.as_str() };
    let entries_dir = std::fs::read_dir(search_dir).unwrap_or_else(|e| {
        eprintln!("Error reading cache directory: {}", e);
        std::process::exit(1);
    });

    let mut book = HashMap::new();
    let mut processed_tasks = Vec::new();

    for entry in entries_dir {
        let entry = entry.unwrap();
        let path = entry.path();
        let name = path.file_name().unwrap().to_str().unwrap();
        if !name.starts_with("task_") || !name.ends_with(".json") {
            continue;
        }

        let data = std::fs::read_to_string(&path).unwrap();
        let res: TaskResult = serde_json::from_str(&data).unwrap_or_else(|e| {
            eprintln!("Error parsing file {}: {}", name, e);
            std::process::exit(1);
        });
        // Results written before the ply field existed are all ply 5.
        let res_ply = res.ply.unwrap_or(5);
        if res_ply != ply {
            eprintln!("File {} holds ply-{} results, expected ply {}", name, res_ply, ply);
            std::process::exit(1);
        }

        for e in res.entries {
            let h = u64::from_str_radix(&e.hash, 16).unwrap_or_else(|err| {
                eprintln!("Invalid hash in file {}: {}", name, err);
                std::process::exit(1);
            });
            if e.ply as u8 != ply {
                eprintln!("Entry {} in file {} is at ply {}, expected ply {}", e.hash, name, e.ply, ply);
                std::process::exit(1);
            }
            book.insert(h, e);
        }
        processed_tasks.push(res.task_index);
    }

    println!("Loaded {} ply-{} entries from {} task chunk files.", book.len(), ply, processed_tasks.len());

    println!("Calculating perfect-play scores for plies 0 to {}...", ply - 1);
    let mut root_board = Board::new();

    struct Compiler<'a> {
        book: &'a mut HashMap<u64, BookEntry>,
        win_loss: bool,
        ply: u8,
    }

    impl<'a> Compiler<'a> {
        fn backup_solve(&mut self, board: &mut Board) -> Result<i16, String> {
            let h = board.canonical_hash();
            if let Some(entry) = self.book.get(&h) {
                return Ok(entry.score);
            }

            if board.filled == self.ply {
                return Err(format!("missing ply {} state in loaded tasks: hash {:016x}", self.ply, h));
            }

            let mask = board.mask;
            let moves = ordered_moves(mask);
            let maximizing = board.next_move > 0;
            let mut best_score = if maximizing { -1000 } else { 1000 };
            let mut best_move = -1i8;
            let mut move_scores = Vec::with_capacity(moves.len());

            for &move_idx in &moves {
                board.play(move_idx);
                let score = self.backup_solve(board)?;
                board.undo();

                move_scores.push(MoveScore {
                    move_idx,
                    score,
                });

                if maximizing {
                    if score > best_score {
                        best_score = score;
                        best_move = move_idx;
                    }
                } else {
                    if score < best_score {
                        best_score = score;
                        best_move = move_idx;
                    }
                }
            }

            let entry = BookEntry {
                version: 1,
                hash: format!("{:016x}", h),
                ply: board.filled as i8,
                next_move: board.next_move,
                score: best_score,
                best_move,
                moves: move_scores,
                line: None,
                cells: board.cells,
                use_win_loss: self.win_loss,
            };

            self.book.insert(h, entry);
            Ok(best_score)
        }
    }

    fn ordered_moves(mask: u32) -> Vec<i8> {
        let mut moves = Vec::with_capacity(21);
        for &i in &crate::tables::STATIC_MOVE_ORDER {
            if (mask & (1 << i)) != 0 {
                moves.push(i);
            }
        }
        moves
    }

    let mut compiler = Compiler {
        book: &mut book,
        win_loss,
        ply,
    };

    match compiler.backup_solve(&mut root_board) {
        Ok(root_score) => {
            println!("Root solved successfully! Score: {}. Total compiled book size: {} entries.", root_score, compiler.book.len());
        }
        Err(e) => {
            eprintln!("Validation error during compile: {}", e);
            std::process::exit(1);
        }
    }

    let out_file_path = std::path::Path::new(out_file);
    let out_f = std::fs::File::create(out_file_path).unwrap_or_else(|e| {
        eprintln!("Error creating output book file: {}", e);
        std::process::exit(1);
    });
    let mut writer = BufWriter::new(out_f);

    let mut keys: Vec<u64> = compiler.book.keys().cloned().collect();
    keys.sort_by(|a, b| {
        let ea = &compiler.book[a];
        let eb = &compiler.book[b];
        if ea.ply != eb.ply {
            ea.ply.cmp(&eb.ply)
        } else {
            a.cmp(b)
        }
    });

    for k in keys {
        let entry = &compiler.book[&k];
        let json_str = serde_json::to_string(entry).unwrap();
        writeln!(writer, "{}", json_str).unwrap();
    }
    writer.flush().unwrap();
    println!("Opening book written to {} successfully.", out_file);
}

fn run_status(ply: u8, bucket: &str, total_tasks: usize) {
    if bucket.is_empty() {
        eprintln!("Error: GCS bucket is required to fetch status.");
        std::process::exit(1);
    }

    let src = format!("gs://{}/{}/", bucket, results_prefix(ply));
    println!("Fetching run status from GCS {}...", src);

    let dest = format!("{}task_*.json", src);
    
    let cmd = std::process::Command::new("gcloud")
        .args(&["storage", "ls", &dest])
        .output();
        
    let mut output_str = String::new();
    let mut success = false;
    
    if let Ok(out) = cmd {
        if out.status.success() {
            output_str = String::from_utf8_lossy(&out.stdout).to_string();
            success = true;
        }
    }
    
    if !success {
        let gsutil_cmd = std::process::Command::new("gsutil")
            .args(&["ls", &dest])
            .output();
        if let Ok(out) = gsutil_cmd {
            if out.status.success() {
                output_str = String::from_utf8_lossy(&out.stdout).to_string();
                success = true;
            }
        }
    }

    if !success {
        if output_str.contains("matched no objects") || output_str.contains("no objects") {
            println!("Progress: 0 / {} chunks completed (0.0%)", total_tasks);
            return;
        }
        eprintln!("Error checking GCS bucket. Output: {}", output_str);
        std::process::exit(1);
    }

    let lines: Vec<&str> = output_str.lines().filter(|l| !l.trim().is_empty()).collect();
    let completed_count = lines.len();

    let pct = (completed_count as f64 * 100.0) / (total_tasks as f64);
    println!("\n--- Distributed Progress Report ---");
    println!("Tasks Completed: {} / {} ({:.2}%)", completed_count, total_tasks, pct);
    println!("Tasks Pending/Running: {}", total_tasks - completed_count);

    if completed_count == 0 {
        return;
    }

    let local_cache = if ply == 5 { "tmp_status_cache".to_string() } else { format!("tmp_status_cache_ply{}", ply) };
    let local_cache = local_cache.as_str();
    let _ = std::fs::create_dir_all(local_cache);

    println!("Syncing result stats files to compute aggregate metrics...");
    let _ = std::process::Command::new("gcloud")
        .args(&["storage", "rsync", "-r", &src, local_cache])
        .status();

    let _ = std::process::Command::new("gsutil")
        .args(&["-m", "rsync", "-r", &src, local_cache])
        .status();

    let entries = std::fs::read_dir(local_cache).unwrap();
    let mut parsed_count = 0;

    struct ProvStats {
        count: usize,
        total_nodes: u64,
        total_probes: u64,
        total_hits: u64,
        total_cutoffs: u64,
        total_elapsed: f64,
        commits: HashMap<String, usize>,
    }

    impl Default for ProvStats {
        fn default() -> Self {
            Self {
                count: 0,
                total_nodes: 0,
                total_probes: 0,
                total_hits: 0,
                total_cutoffs: 0,
                total_elapsed: 0.0,
                commits: HashMap::new(),
            }
        }
    }

    let mut stats_map: HashMap<String, ProvStats> = HashMap::new();

    for entry in entries {
        let entry = entry.unwrap();
        let path = entry.path();
        let name = path.file_name().unwrap().to_str().unwrap();
        if !name.starts_with("task_") || !name.ends_with(".json") {
            continue;
        }

        if let Ok(data) = std::fs::read_to_string(&path) {
            if let Ok(res) = serde_json::from_str::<TaskResult>(&data) {
                let p = res.provenance.clone().unwrap_or_else(|| "go".to_string());
                let c = res.commit.clone().unwrap_or_else(|| "unknown".to_string());
                let entry = stats_map.entry(p).or_default();
                entry.count += 1;
                entry.total_nodes += res.nodes;
                entry.total_probes += res.tt_probes;
                entry.total_hits += res.tt_hits;
                entry.total_cutoffs += res.tt_cutoffs;
                entry.total_elapsed += res.elapsed_seconds;
                *entry.commits.entry(c).or_default() += 1;
                parsed_count += 1;
            }
        }
    }

    if parsed_count > 0 {
        let mut total_elapsed = 0.0;
        for (p, s) in stats_map {
            let avg_elapsed = s.total_elapsed / (s.count as f64);
            total_elapsed += s.total_elapsed;
            println!("\n--- Provenance: {} ---", p.to_uppercase());
            println!("  Tasks Completed: {}", s.count);
            let mut commit_strs: Vec<String> = s.commits.iter().map(|(k, v)| format!("{} ({} tasks)", k, v)).collect();
            commit_strs.sort();
            println!("  Commits: {}", commit_strs.join(", "));
            println!("  Total Nodes Searched: {}", s.total_nodes);
            if s.total_probes > 0 {
                println!("  Aggregated TT Hit Rate: {:.1}% (Hits: {})", (s.total_hits as f64 * 100.0) / (s.total_probes as f64), s.total_hits);
                println!("  Aggregated TT Cutoff Rate: {:.1}% (Cutoffs: {})", (s.total_cutoffs as f64 * 100.0) / (s.total_probes as f64), s.total_cutoffs);
            }
            let avg_dur = std::time::Duration::from_secs_f64(avg_elapsed);
            println!("  Average Task Duration: {:?}", avg_dur);
        }
        if completed_count < total_tasks {
            let overall_avg_elapsed = total_elapsed / (parsed_count as f64);
            let remaining_sec = (total_tasks - completed_count) as f64 * overall_avg_elapsed;
            println!("\nEstimated Single-Thread Core-Hours Remaining: {:.1} hours", remaining_sec / 3600.0);
        }
    }
}

fn run_deploy(
    ply: u8,
    project: &str,
    region: &str,
    bucket: &str,
    machine_type: &str,
    total_tasks: usize,
    run_tasks: i32,
    parallelism: usize,
    win_loss: bool,
) {
    if project.is_empty() {
        eprintln!("Error: --project is required for deployment");
        std::process::exit(1);
    }
    if bucket.is_empty() {
        eprintln!("Error: --bucket is required for deployment");
        std::process::exit(1);
    }

    println!("=== 1. Building solve_v4 for Linux (amd64) ===");
    
    let _ = std::fs::create_dir_all("bin");

    let status = std::process::Command::new("cargo")
        .args(&[
            "build",
            "--release",
            "--target", "x86_64-unknown-linux-musl",
        ])
        .env("RUSTFLAGS", "-C linker-flavor=ld.lld -C linker=rust-lld -C target-cpu=x86-64-v3")
        .status();

    match status {
        Ok(s) if s.success() => {
            println!("Build successful!");
        }
        _ => {
            eprintln!("Build failed!");
            std::process::exit(1);
        }
    }

    let source_path = "target/x86_64-unknown-linux-musl/release/black-hole-rust";
    let dest_path = "bin/solve_v4_linux";
    if let Err(e) = std::fs::copy(source_path, dest_path) {
        eprintln!("Failed to copy binary to bin/solve_v4_linux: {}", e);
        std::process::exit(1);
    }
    println!("Binary copied successfully to bin/solve_v4_linux");

    println!("=== 2. Uploading binary to GCS gs://{}/bin/solve_v4_linux ===", bucket);
    if let Err(e) = upload_to_gcs_fallback(bucket, "bin/solve_v4_linux", "bin/solve_v4_linux") {
        eprintln!("Failed to upload binary: {}", e);
        std::process::exit(1);
    }
    println!("Upload successful.");

    println!("=== 3. Generating GCP Batch Job Config ===");
    let mut memory_mib = 32768;
    let mut tt_bits = 30;

    if machine_type.contains("highcpu-8") {
        if machine_type.contains("c3-highcpu-8") {
            memory_mib = 16384;
            tt_bits = 29;
        } else {
            memory_mib = 8192;
            tt_bits = 28;
        }
    }

    let script_text = format!(
        "export TT_BITS={} && TOKEN=$(curl -s -H \"Metadata-Flavor: Google\" http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token | python3 -c \"import sys, json; print(json.load(sys.stdin)['access_token'])\") && curl -s -H \"Authorization: Bearer $TOKEN\" -o /tmp/solve_v4 https://storage.googleapis.com/{}/bin/solve_v4_linux && chmod +x /tmp/solve_v4 && /tmp/solve_v4 --mode=worker --ply={} --total-tasks={} --bucket={} --win-loss={}",
        tt_bits, bucket, ply, total_tasks, bucket, win_loss
    );

    let job_config = serde_json::json!({
        "taskGroups": [
            {
                "taskCount": run_tasks.to_string(),
                "parallelism": parallelism.to_string(),
                "taskCountPerNode": 1,
                "taskSpec": {
                    "runnables": [
                        {
                            "script": {
                                "text": script_text
                            }
                        }
                    ],
                    "computeResource": {
                        "cpuMilli": "8000",
                        "memoryMib": memory_mib.to_string()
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
                        "network": format!("projects/{}/global/networks/default", project),
                        "subnetwork": format!("projects/{}/regions/{}/subnetworks/default", project, region),
                        "noExternalIpAddress": true
                    }
                ]
            },
            "instances": [
                {
                    "policy": {
                        "machineType": machine_type,
                        "provisioningModel": "SPOT"
                    }
                }
            ]
        },
        "logsPolicy": {
            "destination": "CLOUD_LOGGING"
        }
    });

    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let job_name = format!("black-hole-solve-v4-{}", timestamp);
    let tmp_file = std::env::temp_dir().join(format!("{}.json", job_name));
    
    let file = std::fs::File::create(&tmp_file).unwrap();
    serde_json::to_writer_pretty(file, &job_config).unwrap();
    println!("Config file generated at: {}", tmp_file.display());

    println!("=== 4. Submitting GCP Batch Job: {} ===", job_name);
    let submit_status = std::process::Command::new("gcloud")
        .args(&[
            "batch", "jobs", "submit", &job_name,
            &format!("--config={}", tmp_file.display()),
            &format!("--location={}", region),
            &format!("--project={}", project),
        ])
        .status();

    match submit_status {
        Ok(s) if s.success() => {
            println!("Job submitted successfully!");
        }
        _ => {
            eprintln!("Job submission failed!");
            std::process::exit(1);
        }
    }
}

fn get_metadata_token() -> Result<String, String> {
    let output = std::process::Command::new("curl")
        .args(&[
            "-s",
            "-H", "Metadata-Flavor: Google",
            "--connect-timeout", "3",
            "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
        ])
        .output()
        .map_err(|e| format!("Failed to run curl: {}", e))?;

    if !output.status.success() {
        return Err(format!("curl failed: {:?}", output.status));
    }

    let json_str = String::from_utf8_lossy(&output.stdout);
    let json: serde_json::Value = serde_json::from_str(&json_str)
        .map_err(|e| format!("Failed to parse token JSON: {}", e))?;

    let token = json["access_token"]
        .as_str()
        .ok_or_else(|| "access_token not found in response".to_string())?;

    Ok(token.to_string())
}

fn upload_to_gcs(bucket: &str, local_file: &str, remote_path: &str) -> Result<(), String> {
    match get_metadata_token() {
        Ok(token) => {
            let url = format!("https://storage.googleapis.com/{}/{}", bucket, remote_path);
            let status = std::process::Command::new("curl")
                .args(&[
                    "-s",
                    "-f",
                    "-X", "PUT",
                    "-H", &format!("Authorization: Bearer {}", token),
                    "-H", "Content-Type: application/json",
                    "--upload-file", local_file,
                    &url
                ])
                .status();

            match status {
                Ok(s) if s.success() => return Ok(()),
                _ => {
                    eprintln!("Metadata token GCS upload via curl failed. Trying fallback...");
                }
            }
        }
        Err(e) => {
            eprintln!("Failed to get metadata token: {}. Trying fallback...", e);
        }
    }

    upload_to_gcs_fallback(bucket, local_file, remote_path)
}

fn upload_to_gcs_fallback(bucket: &str, local_file: &str, remote_path: &str) -> Result<(), String> {
    let dest = format!("gs://{}/{}", bucket, remote_path);
    let status = std::process::Command::new("gcloud")
        .args(&["storage", "cp", local_file, &dest])
        .status();
        
    match status {
        Ok(s) if s.success() => return Ok(()),
        _ => {
            let gsutil_status = std::process::Command::new("gsutil")
                .args(&["cp", local_file, &dest])
                .status();
            match gsutil_status {
                Ok(s) if s.success() => return Ok(()),
                Err(e) => return Err(format!("gcloud and gsutil both failed: {}", e)),
                Ok(s) => return Err(format!("gsutil failed with status: {:?}", s)),
            }
        }
    }
}

fn gcs_file_exists(bucket: &str, path: &str) -> bool {
    match get_metadata_token() {
        Ok(token) => {
            let url = format!("https://storage.googleapis.com/{}/{}", bucket, path);
            let status = std::process::Command::new("curl")
                .args(&[
                    "-s",
                    "-f",
                    "-I",
                    "-H", &format!("Authorization: Bearer {}", token),
                    &url
                ])
                .status();
            match status {
                Ok(s) => s.success(),
                Err(_) => gcs_file_exists_fallback(bucket, path),
            }
        }
        Err(_) => gcs_file_exists_fallback(bucket, path),
    }
}

fn gcs_file_exists_fallback(bucket: &str, path: &str) -> bool {
    let dest = format!("gs://{}/{}", bucket, path);
    let status = std::process::Command::new("gcloud")
        .args(&["storage", "ls", &dest])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
        
    if let Ok(s) = status {
        if s.success() {
            return true;
        }
    }
    
    let gsutil_status = std::process::Command::new("gsutil")
        .args(&["ls", &dest])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
        
    if let Ok(s) = gsutil_status {
        s.success()
    } else {
        false
    }
}

fn log_json(val: &serde_json::Value) {
    if let Ok(json_str) = serde_json::to_string(val) {
        println!("{}", json_str);
    } else {
        eprintln!("logging error: {:?}", val);
    }
}

fn run_debug() {
    let mut board = Board::new();
    // Play 5 moves
    board.play(4);
    board.play(7);
    board.play(8);
    board.play(11);
    board.play(12);

    let tt = TranspositionTable::new(1024);
    let mut stats = SearchStats::new();

    println!("Initial stats: local_nodes={}, local_nodes_at_depth[6]={}", stats.local_nodes, stats.local_nodes_at_depth[6]);

    let mut state = minimax::SearchState {
        start_time: std::time::Instant::now(),
        limits: minimax::SearchLimits { _win_seconds: 0.0, _draw_seconds: 0.0, limit_seconds: 0.0 },
        aborted: false,
    };
    
    // Play move 1 (ply 6) and run minimax
    board.play(1);
    let (score, aborted) = minimax::minimax(
        &mut board,
        -board::SCORE_LIMIT - 2,
        board::SCORE_LIMIT + 2,
        false, // child maximizing
        false, // win_loss
        &mut state,
        &mut stats,
        &tt
    );
    board.undo();

    println!("Search result: score={}, aborted={}", score, aborted);
    println!("After search (unflushed):");
    println!("stats.local_nodes = {}", stats.local_nodes);
    for i in 0..22 {
        if stats.local_nodes_at_depth[i] > 0 || stats.local_tt_at_depth[i].probes > 0 {
            println!("  Depth {}: local_nodes={}, probes={}, hits={}, cutoffs={}",
                     i, stats.local_nodes_at_depth[i], stats.local_tt_at_depth[i].probes,
                     stats.local_tt_at_depth[i].hits, stats.local_tt_at_depth[i].cutoffs);
        }
    }

    stats.flush();

    println!("After search (flushed):");
    println!("NODES = {}", NODES.load(Ordering::Relaxed));
    for i in 0..22 {
        let n = NODES_AT_DEPTH[i].load(Ordering::Relaxed);
        let p = TT_PROBES_AT_DEPTH[i].load(Ordering::Relaxed);
        let h = TT_HITS_AT_DEPTH[i].load(Ordering::Relaxed);
        let c = TT_CUTOFFS_AT_DEPTH[i].load(Ordering::Relaxed);
        if n > 0 || p > 0 {
            println!("  Depth {}: NODES_AT_DEPTH={}, PROBES={}, HITS={}, CUTOFFS={}",
                     i, n, p, h, c);
        }
    }
}
