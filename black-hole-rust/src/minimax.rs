use std::sync::atomic::{AtomicU64, Ordering};
use crate::board::{Board, SCORE_LIMIT};

// Transposition table NodeType
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodeType {
    Exact = 0,
    Alpha = 1,
    Beta = 2,
}



#[derive(Clone, Copy, Debug)]
pub struct TTEntry {
    pub hash: u64,
    pub score: i8,
    pub entry_type: NodeType,
    pub best_move: i8,
}

const TT_TYPE_SHIFT: u32 = 8;
const TT_MOVE_SHIFT: u32 = 10;
const TT_TAG_SHIFT: u32 = 15;

/// Depth at which TT probing and storing are cut off in favor of uncached alpha-beta search.
pub const TT_CUTOFF_PLY: u8 = 13;

const STATIC_MOVE_MASKS: [u32; 21] = {
    let mut masks = [0u32; 21];
    let mut idx = 0;
    while idx < 21 {
        masks[idx] = 1 << crate::tables::STATIC_MOVE_ORDER[idx];
        idx += 1;
    }
    masks
};

const NB_MASK: [u32; 21] = {
    let mut masks = [0u32; 21];
    let mut i = 0;
    while i < 21 {
        let count = crate::tables::NEIGHBOR_COUNTS[i] as usize;
        let mut k = 0;
        let mut m = 0u32;
        while k < count {
            m |= 1 << (crate::tables::NEIGHBORS[i][k] as usize);
            k += 1;
        }
        masks[i] = m;
        i += 1;
    }
    masks
};

pub struct TranspositionTable {
    table: Vec<AtomicU64>,
    index_bits: u32,
    mask: u64,
}

impl TranspositionTable {
    pub fn new(size: usize) -> Self {
        let index_bits = size.trailing_zeros();
        
        let mut table = Vec::with_capacity(size);
        for _ in 0..size {
            table.push(AtomicU64::new(0));
        }

        let mask = size as u64 - 1;
        Self {
            table,
            index_bits,
            mask,
        }
    }

    #[inline]
    pub fn load(&self, idx: usize, hash: u64) -> Option<TTEntry> {
        let w = self.table[idx].load(Ordering::Relaxed);
        if w == 0 {
            return None;
        }
        let tag = hash >> self.index_bits;
        let stored_tag = w >> TT_TAG_SHIFT;
        if stored_tag != tag {
            return None;
        }
        let score = w as u8 as i8;
        let type_val = (w >> TT_TYPE_SHIFT) & 0x3;
        let entry_type = match type_val {
            0 => NodeType::Exact,
            1 => NodeType::Alpha,
            2 => NodeType::Beta,
            _ => return None,
        };
        let best_move = ((w >> TT_MOVE_SHIFT) & 0x1f) as u8 as i8 - 1;
        Some(TTEntry {
            hash,
            score,
            entry_type,
            best_move,
        })
    }

    #[inline]
    pub fn store(&self, idx: usize, entry: TTEntry) {
        let type_val = entry.entry_type as u64;
        let move_val = (entry.best_move + 1) as u64 & 0x1f;
        let tag_val = entry.hash >> self.index_bits;
        let w = (entry.score as u8 as u64)
            | (type_val << TT_TYPE_SHIFT)
            | (move_val << TT_MOVE_SHIFT)
            | (tag_val << TT_TAG_SHIFT);
        self.table[idx].store(w, Ordering::Relaxed);
    }

    #[inline(always)]
    pub fn index(&self, hash: u64) -> usize {
        (hash & self.mask) as usize
    }
}

// Global stats
pub static NODES: AtomicU64 = AtomicU64::new(0);
pub static NODES_AT_DEPTH: [AtomicU64; 22] = [
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0)
];

pub static TT_PROBES_AT_DEPTH: [AtomicU64; 22] = [
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0)
];

pub static TT_HITS_AT_DEPTH: [AtomicU64; 22] = [
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0)
];

pub static TT_CUTOFFS_AT_DEPTH: [AtomicU64; 22] = [
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0)
];

pub static TT_STORES_AT_DEPTH: [AtomicU64; 22] = [
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0),
    AtomicU64::new(0), AtomicU64::new(0)
];

pub fn reset_stats() {
    NODES.store(0, Ordering::Relaxed);
    for x in &NODES_AT_DEPTH { x.store(0, Ordering::Relaxed); }
    for x in &TT_PROBES_AT_DEPTH { x.store(0, Ordering::Relaxed); }
    for x in &TT_HITS_AT_DEPTH { x.store(0, Ordering::Relaxed); }
    for x in &TT_CUTOFFS_AT_DEPTH { x.store(0, Ordering::Relaxed); }
    for x in &TT_STORES_AT_DEPTH { x.store(0, Ordering::Relaxed); }
}

#[derive(Default, Clone, Copy, Debug)]
pub struct TtDepthCounters {
    pub probes: u64,
    pub hits: u64,
    pub cutoffs: u64,
    pub stores: u64,
}

pub struct SearchStats {
    pub local_nodes: u64,
    pub local_nodes_at_depth: [u64; 22],
    pub local_tt_at_depth: [TtDepthCounters; 22],
}

impl SearchStats {
    pub fn new() -> Self {
        Self {
            local_nodes: 0,
            local_nodes_at_depth: [0; 22],
            local_tt_at_depth: [TtDepthCounters::default(); 22],
        }
    }

    pub fn flush(&mut self) {
        if self.local_nodes != 0 {
            NODES.fetch_add(self.local_nodes, Ordering::Relaxed);
            self.local_nodes = 0;
        }

        for i in 0..22 {
            if self.local_nodes_at_depth[i] != 0 {
                NODES_AT_DEPTH[i].fetch_add(self.local_nodes_at_depth[i], Ordering::Relaxed);
                self.local_nodes_at_depth[i] = 0;
            }
            let c = &mut self.local_tt_at_depth[i];
            if c.probes == 0 && c.stores == 0 {
                continue;
            }
            if c.probes != 0 {
                TT_PROBES_AT_DEPTH[i].fetch_add(c.probes, Ordering::Relaxed);
            }
            if c.hits != 0 {
                TT_HITS_AT_DEPTH[i].fetch_add(c.hits, Ordering::Relaxed);
            }
            if c.cutoffs != 0 {
                TT_CUTOFFS_AT_DEPTH[i].fetch_add(c.cutoffs, Ordering::Relaxed);
            }
            if c.stores != 0 {
                TT_STORES_AT_DEPTH[i].fetch_add(c.stores, Ordering::Relaxed);
            }
            *c = TtDepthCounters::default();
        }
    }
}

pub struct SearchLimits {
    pub _win_seconds: f64,
    pub _draw_seconds: f64,
    pub limit_seconds: f64,
}

pub struct SearchState {
    pub start_time: std::time::Instant,
    pub limits: SearchLimits,
    pub aborted: bool,
}

const LEAF_INF: i16 = 127;

#[inline(always)]
fn pair_val(c0: usize, s0: i16, c1: usize, s1: i16) -> i16 {
    let mut m = s0;
    if s1 < m {
        m = s1;
    }
    if (NB_MASK[c0] & (1 << c1)) != 0 {
        m += 10;
    }
    m
}

#[inline(always)]
fn tri_val(c0: usize, s0: i16, c1: usize, s1: i16, c2: usize, s2: i16) -> i16 {
    let a01 = (((NB_MASK[c0] >> c1) & 1) * 10) as i16;
    let a02 = (((NB_MASK[c0] >> c2) & 1) * 10) as i16;
    let a12 = (((NB_MASK[c1] >> c2) & 1) * 10) as i16;
    let mut best = pair_val(c1, s1 - a01, c2, s2 - a02);
    let v1 = pair_val(c0, s0 - a01, c2, s2 - a12);
    if v1 > best {
        best = v1;
    }
    let v2 = pair_val(c0, s0 - a02, c1, s1 - a12);
    if v2 > best {
        best = v2;
    }
    best
}

#[inline(always)]
fn quad_val(cs: [usize; 4], ss: [i16; 4], alpha: i16) -> i16 {
    let mut best = LEAF_INF;
    for i in 0..4 {
        let mut rc = [0usize; 3];
        let mut rs = [0i16; 3];
        let mut k = 0;
        let mask = NB_MASK[cs[i]];
        for j in 0..4 {
            if j == i {
                continue;
            }
            rc[k] = cs[j];
            rs[k] = ss[j] + (((mask >> cs[j]) & 1) * 9) as i16;
            k += 1;
        }
        let v = tri_val(rc[0], rs[0], rc[1], rs[1], rc[2], rs[2]);
        if v < best {
            best = v;
            if best <= alpha {
                return best;
            }
        }
    }
    best
}

#[inline(always)]
fn quint_val(cs: [usize; 5], ss: [i16; 5], mut alpha: i16, beta: i16) -> i16 {
    let mut best = -LEAF_INF;
    for i in 0..5 {
        let mut rc = [0usize; 4];
        let mut rs = [0i16; 4];
        let mut k = 0;
        let mask = NB_MASK[cs[i]];
        for j in 0..5 {
            if j == i {
                continue;
            }
            rc[k] = cs[j];
            rs[k] = ss[j] - (((mask >> cs[j]) & 1) * 9) as i16;
            k += 1;
        }
        let v = quad_val(rc, rs, alpha);
        if v > best {
            best = v;
            if v > alpha {
                alpha = v;
                if alpha >= beta {
                    return best;
                }
            }
        }
    }
    best
}

#[inline(always)]
fn sext_val(cs: [usize; 6], ss: [i16; 6], alpha: i16, mut beta: i16) -> i16 {
    let mut best = LEAF_INF;
    for i in 0..6 {
        let mut rc = [0usize; 5];
        let mut rs = [0i16; 5];
        let mut k = 0;
        let mask = NB_MASK[cs[i]];
        for j in 0..6 {
            if j == i {
                continue;
            }
            rc[k] = cs[j];
            rs[k] = ss[j] + (((mask >> cs[j]) & 1) * 8) as i16;
            k += 1;
        }
        let v = quint_val(rc, rs, alpha, beta);
        if v < best {
            best = v;
            if v < beta {
                beta = v;
                if alpha >= beta {
                    return best;
                }
            }
        }
    }
    best
}

pub fn minimax(
    b: &mut Board,
    mut alpha: i16,
    mut beta: i16,
    maximizing: bool,
    use_win_loss: bool,
    state: &mut SearchState,
    stats: &mut SearchStats,
    tt: &TranspositionTable,
) -> (i16, bool) {
    stats.local_nodes += 1;
    let filled = b.filled as usize;
    stats.local_nodes_at_depth[filled] += 1;

    if stats.local_nodes & 4095 == 0 {
        if state.limits.limit_seconds > 0.0 && !state.aborted {
            if state.start_time.elapsed().as_secs_f64() > state.limits.limit_seconds {
                state.aborted = true;
            }
        }
        if stats.local_nodes >= 2_000_000 {
            stats.flush();
        }
    }
    if state.aborted {
        return (0, true);
    }

    if b.filled >= 15 {
        let n = 21 - b.filled as usize;
        let mut cs = [0usize; 6];
        let mut ss = [0i16; 6];
        let mut m = b.mask;
        for i in 0..n {
            let c = m.trailing_zeros() as usize;
            m &= m - 1;
            cs[i] = c;
            let count = crate::tables::NEIGHBOR_COUNTS[c] as usize;
            let mut s = 0i16;
            for k in 0..count {
                let n_idx = crate::tables::NEIGHBORS[c][k] as usize;
                s -= b.cells[n_idx] as i16;
            }
            ss[i] = s;
        }
        let leaf_alpha = if use_win_loss { -LEAF_INF } else { alpha };
        let leaf_beta = if use_win_loss { LEAF_INF } else { beta };
        let score = match n {
            1 => ss[0],
            2 => pair_val(cs[0], ss[0], cs[1], ss[1]),
            3 => tri_val(cs[0], ss[0], cs[1], ss[1], cs[2], ss[2]),
            4 => quad_val([cs[0], cs[1], cs[2], cs[3]], [ss[0], ss[1], ss[2], ss[3]], leaf_alpha),
            5 => quint_val([cs[0], cs[1], cs[2], cs[3], cs[4]], [ss[0], ss[1], ss[2], ss[3], ss[4]], leaf_alpha, leaf_beta),
            6 => sext_val(cs, ss, leaf_alpha, leaf_beta),
            _ => unreachable!(),
        };
        if use_win_loss {
            if score > 0 {
                return (1, false);
            } else if score < 0 {
                return (-1, false);
            } else {
                return (0, false);
            }
        }
        return (score, false);
    }

    if b.filled >= TT_CUTOFF_PLY {
        let mask = b.mask;
        if maximizing {
            let mut best_score = -SCORE_LIMIT - 2;
            for loop_idx in 0..21 {
                let move_mask = STATIC_MOVE_MASKS[loop_idx];
                if (mask & move_mask) == 0 {
                    continue;
                }
                let i = crate::tables::STATIC_MOVE_ORDER[loop_idx];
                b.play(i);
                let (score, aborted) = minimax(b, alpha, beta, false, use_win_loss, state, stats, tt);
                b.undo();
                if aborted {
                    return (0, true);
                }
                if score > best_score {
                    best_score = score;
                    if best_score > alpha {
                        alpha = best_score;
                        if beta <= alpha {
                            break;
                        }
                    }
                }
            }
            return (best_score, false);
        } else {
            let mut best_score = SCORE_LIMIT + 2;
            for loop_idx in 0..21 {
                let move_mask = STATIC_MOVE_MASKS[loop_idx];
                if (mask & move_mask) == 0 {
                    continue;
                }
                let i = crate::tables::STATIC_MOVE_ORDER[loop_idx];
                b.play(i);
                let (score, aborted) = minimax(b, alpha, beta, true, use_win_loss, state, stats, tt);
                b.undo();
                if aborted {
                    return (0, true);
                }
                if score < best_score {
                    best_score = score;
                    if best_score < beta {
                        beta = best_score;
                        if beta <= alpha {
                            break;
                        }
                    }
                }
            }
            return (best_score, false);
        }
    }

    let hash = b.canonical_hash();
    let idx = tt.index(hash);

    stats.local_tt_at_depth[filled].probes += 1;
    let mut tt_move = -1i8;

    if let Some(entry) = tt.load(idx, hash) {
        stats.local_tt_at_depth[filled].hits += 1;
        tt_move = entry.best_move;
        if entry.entry_type == NodeType::Exact {
            stats.local_tt_at_depth[filled].cutoffs += 1;
            return (entry.score as i16, false);
        }
        if entry.entry_type == NodeType::Alpha && (entry.score as i16) <= alpha {
            stats.local_tt_at_depth[filled].cutoffs += 1;
            return (entry.score as i16, false);
        }
        if entry.entry_type == NodeType::Beta && (entry.score as i16) >= beta {
            stats.local_tt_at_depth[filled].cutoffs += 1;
            return (entry.score as i16, false);
        }
    }

    let res_score;
    let mut best_move = -1i8;
    let orig_alpha = alpha;
    let orig_beta = beta;
    let mask = b.mask;

    if maximizing {
        let mut best_score = -SCORE_LIMIT - 2;
        if tt_move >= 0 && (mask & (1 << tt_move)) != 0 {
            b.play(tt_move);
            let (score, aborted) = minimax(b, alpha, beta, false, use_win_loss, state, stats, tt);
            b.undo();
            if aborted {
                return (0, true);
            }
            best_score = score;
            best_move = tt_move;
            if best_score > alpha {
                alpha = best_score;
            }
        }

        if beta > alpha {
            for loop_idx in 0..21 {
                let i = crate::tables::STATIC_MOVE_ORDER[loop_idx];
                if i == tt_move {
                    continue;
                }
                let move_mask = STATIC_MOVE_MASKS[loop_idx];
                if (mask & move_mask) == 0 {
                    continue;
                }
                b.play(i);
                let (score, aborted) = minimax(b, alpha, beta, false, use_win_loss, state, stats, tt);
                b.undo();
                if aborted {
                    return (0, true);
                }
                if score > best_score {
                    best_score = score;
                    best_move = i;
                    if best_score > alpha {
                        alpha = best_score;
                        if beta <= alpha {
                            break;
                        }
                    }
                }
            }
        }
        res_score = best_score;
    } else {
        let mut best_score = SCORE_LIMIT + 2;
        if tt_move >= 0 && (mask & (1 << tt_move)) != 0 {
            b.play(tt_move);
            let (score, aborted) = minimax(b, alpha, beta, true, use_win_loss, state, stats, tt);
            b.undo();
            if aborted {
                return (0, true);
            }
            best_score = score;
            best_move = tt_move;
            if best_score < beta {
                beta = best_score;
            }
        }

        if beta > alpha {
            for loop_idx in 0..21 {
                let i = crate::tables::STATIC_MOVE_ORDER[loop_idx];
                if i == tt_move {
                    continue;
                }
                let move_mask = STATIC_MOVE_MASKS[loop_idx];
                if (mask & move_mask) == 0 {
                    continue;
                }
                b.play(i);
                let (score, aborted) = minimax(b, alpha, beta, true, use_win_loss, state, stats, tt);
                b.undo();
                if aborted {
                    return (0, true);
                }
                if score < best_score {
                    best_score = score;
                    best_move = i;
                    if best_score < beta {
                        beta = best_score;
                        if beta <= alpha {
                            break;
                        }
                    }
                }
            }
        }
        res_score = best_score;
    }

    let entry_type = if res_score <= orig_alpha {
        NodeType::Alpha
    } else if res_score >= orig_beta {
        NodeType::Beta
    } else {
        NodeType::Exact
    };

    tt.store(idx, TTEntry {
        hash,
        score: res_score as i8,
        entry_type,
        best_move,
    });
    stats.local_tt_at_depth[filled].stores += 1;

    (res_score, false)
}

#[derive(Clone, Copy, Debug)]
pub struct MoveScore {
    pub move_idx: i8,
    pub score: i16,
}

impl serde::Serialize for MoveScore {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeStruct;
        let mut state = serializer.serialize_struct("MoveScore", 2)?;
        state.serialize_field("move", &self.move_idx)?;
        state.serialize_field("score", &self.score)?;
        state.end()
    }
}

impl<'de> serde::Deserialize<'de> for MoveScore {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        use serde::de::{self, MapAccess, Visitor};
        struct MoveScoreVisitor;
        impl<'de> Visitor<'de> for MoveScoreVisitor {
            type Value = MoveScore;
            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("struct MoveScore")
            }
            fn visit_map<V>(self, mut map: V) -> Result<MoveScore, V::Error>
            where
                V: MapAccess<'de>,
            {
                let mut move_idx = None;
                let mut score = None;
                while let Some(key) = map.next_key::<String>()? {
                    match key.as_str() {
                        "move" => move_idx = Some(map.next_value()?),
                        "score" => score = Some(map.next_value()?),
                        _ => { let _ : serde::de::IgnoredAny = map.next_value()?; }
                    }
                }
                let move_idx = move_idx.ok_or_else(|| de::Error::missing_field("move"))?;
                let score = score.ok_or_else(|| de::Error::missing_field("score"))?;
                Ok(MoveScore { move_idx, score })
            }
        }
        deserializer.deserialize_map(MoveScoreVisitor)
    }
}

pub fn evaluate_moves(
    b: &mut Board,
    use_win_loss: bool,
    stats: &mut SearchStats,
    tt: &TranspositionTable,
) -> Vec<MoveScore> {
    let child_maximizing = b.next_move <= 0;
    let mask = b.mask;
    let mut out = Vec::with_capacity(21);

    for loop_idx in 0..21 {
        let i = crate::tables::STATIC_MOVE_ORDER[loop_idx];
        let move_mask = STATIC_MOVE_MASKS[loop_idx];
        if (mask & move_mask) == 0 {
            continue;
        }
        b.play(i);
        let mut state = SearchState {
            start_time: std::time::Instant::now(),
            limits: SearchLimits { _win_seconds: 0.0, _draw_seconds: 0.0, limit_seconds: 0.0 },
            aborted: false,
        };
        let (score, _) = minimax(b, -SCORE_LIMIT - 2, SCORE_LIMIT + 2, child_maximizing, use_win_loss, &mut state, stats, tt);
        b.undo();
        out.push(MoveScore { move_idx: i, score });
    }
    stats.flush();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_minimax_endgame() {
        let mut b = Board::new();
        for i in 0..19 {
            b.play(i);
        }
        let tt = TranspositionTable::new(1024);
        let mut stats = SearchStats::new();
        let mut state = SearchState {
            start_time: std::time::Instant::now(),
            limits: SearchLimits { _win_seconds: 0.0, _draw_seconds: 0.0, limit_seconds: 0.0 },
            aborted: false,
        };
        let maximizing = b.next_move > 0;
        let (score, aborted) = minimax(&mut b, -SCORE_LIMIT - 2, SCORE_LIMIT + 2, maximizing, false, &mut state, &mut stats, &tt);
        assert!(!aborted);

        // Verify with the actual plays
        let empty: Vec<usize> = (0..21).filter(|&i| (b.mask & (1 << i)) != 0).collect();
        assert_eq!(empty.len(), 2);
        let mut best_sim = if maximizing { -1000 } else { 1000 };
        for &m in &empty {
            b.play(m as i8);
            let s = b.score;
            b.undo();
            if maximizing {
                if s > best_sim { best_sim = s; }
            } else {
                if s < best_sim { best_sim = s; }
            }
        }
        assert_eq!(score, best_sim);
    }

    #[test]
    fn test_evaluate_moves_depth_14() {
        let mut b = Board::new();
        for i in 0..14 {
            b.play(i);
        }
        let tt = TranspositionTable::new(65536);
        let mut stats = SearchStats::new();
        let moves = evaluate_moves(&mut b, false, &mut stats, &tt);
        assert_eq!(moves.len(), 7);
        for m in moves {
            assert!(m.score >= -55 && m.score <= 55);
        }
    }
}
