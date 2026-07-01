pub mod board;
pub mod tables;
pub mod minimax;
pub mod opening_book;

use std::ffi::CStr;
use std::os::raw::c_char;
use std::sync::Arc;

pub struct SolverContext {
    book: Option<crate::opening_book::OpeningBook>,
    tt: Arc<crate::minimax::TranspositionTable>,
}

#[repr(C)]
pub struct SolveResult {
    pub move_idx: i32,
    pub score: i32,
    pub status: i32, // 0 = success, -1 = error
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

#[unsafe(no_mangle)]
pub unsafe extern "C" fn init_solver(
    book_path_str: *const c_char,
    use_book: bool,
    tt_size: usize,
) -> *mut SolverContext {
    let book_path = if !book_path_str.is_null() {
        match unsafe { CStr::from_ptr(book_path_str) }.to_str() {
            Ok(s) => s.to_string(),
            Err(_) => String::new(),
        }
    } else {
        String::new()
    };

    let book = if use_book && !book_path.is_empty() {
        let path = std::path::Path::new(&book_path);
        if path.is_file() {
            match crate::opening_book::OpeningBook::load(path) {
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

    let actual_tt_size = if tt_size == 0 {
        configured_tt_size("query")
    } else {
        tt_size
    };

    let tt = Arc::new(crate::minimax::TranspositionTable::new(actual_tt_size));

    let ctx = Box::new(SolverContext { book, tt });
    Box::into_raw(ctx)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn solve_board(
    ctx_ptr: *mut SolverContext,
    moves_str_ptr: *const c_char,
    win_loss: bool,
    shuffle: bool,
    seed: u64,
) -> SolveResult {
    if ctx_ptr.is_null() {
        return SolveResult { move_idx: -1, score: 0, status: -1 };
    }

    let ctx = unsafe { &mut *ctx_ptr };

    let moves_str = if moves_str_ptr.is_null() {
        ""
    } else {
        match unsafe { CStr::from_ptr(moves_str_ptr) }.to_str() {
            Ok(s) => s,
            Err(_) => return SolveResult { move_idx: -1, score: 0, status: -1 },
        }
    };

    let mut board = crate::board::Board::new();
    if !moves_str.is_empty() {
        for m_str in moves_str.split(',') {
            if let Ok(m) = m_str.trim().parse::<i8>() {
                if m >= 0 && m < 21 {
                    board.play(m);
                } else {
                    return SolveResult { move_idx: -1, score: 0, status: -1 };
                }
            } else {
                return SolveResult { move_idx: -1, score: 0, status: -1 };
            }
        }
    }

    if let Some(ref book) = ctx.book {
        if let Some((selected_move, score)) = book.choose_move(&board, win_loss, shuffle, seed) {
            return SolveResult {
                move_idx: selected_move as i32,
                score: score as i32,
                status: 0,
            };
        }
    }

    let mut stats = crate::minimax::SearchStats::new();
    let scores = crate::minimax::evaluate_moves(&mut board, win_loss, &mut stats, &ctx.tt);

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
        return SolveResult { move_idx: -1, score: 0, status: -1 };
    }

    let selected_move = if shuffle {
        let mut rng = crate::opening_book::SimpleRng::with_seed(seed);
        if let Some(m) = rng.choose(&best_moves) {
            m
        } else {
            *best_moves.iter().min().unwrap()
        }
    } else {
        *best_moves.iter().min().unwrap()
    };

    SolveResult {
        move_idx: selected_move as i32,
        score: best_score as i32,
        status: 0,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn free_solver(ctx_ptr: *mut SolverContext) {
    if !ctx_ptr.is_null() {
        let _ = unsafe { Box::from_raw(ctx_ptr) };
    }
}
