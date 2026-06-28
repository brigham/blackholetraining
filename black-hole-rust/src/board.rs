use crate::tables::{
    NEIGHBORS, NEIGHBOR_COUNTS, SYM_MAPS, ZOBRIST_SCORE_TABLE, ZOBRIST_TABLE, SAFE_SWAP_TABLE
};

pub const CELL_COUNT: usize = 21;
pub const SYMMETRY_COUNT: usize = 6;
pub const GAME_OVER_PLY: usize = 20;
pub const MAX_PIECE_VALUE: i8 = 10;
pub const SCORE_LIMIT: i16 = 100;
pub const SAFE_SENTINEL_IDX: usize = 20;

#[derive(Clone, Copy, Debug)]
pub struct Board {
    pub cells: [i8; CELL_COUNT],
    pub open_count: [i8; CELL_COUNT],
    pub history: [i8; CELL_COUNT],
    pub next_move: i8,
    pub filled: u8,
    pub score: i16,
    pub mask: u32,
    pub hashes: [u64; SYMMETRY_COUNT],
    pub placed_neighbors_sum: [i16; CELL_COUNT],
}

#[inline(always)]
fn val_to_zobrist_idx(val: i8) -> usize {
    if val < 0 {
        (val + MAX_PIECE_VALUE) as usize
    } else {
        (val + MAX_PIECE_VALUE - 1) as usize
    }
}

#[inline(always)]
fn score_to_zobrist_idx(score: i16) -> usize {
    (score + SCORE_LIMIT) as usize
}

impl Board {
    pub fn new() -> Self {
        let mut open_count = [0; CELL_COUNT];
        open_count.copy_from_slice(&NEIGHBOR_COUNTS);

        let h_score = ZOBRIST_SCORE_TABLE[score_to_zobrist_idx(0)];
        let hashes = [h_score; SYMMETRY_COUNT];

        Self {
            cells: [0; CELL_COUNT],
            open_count,
            history: [0; CELL_COUNT],
            next_move: 1,
            filled: 0,
            score: 0,
            mask: (1 << CELL_COUNT) - 1,
            hashes,
            placed_neighbors_sum: [0; CELL_COUNT],
        }
    }

    #[inline]
    pub fn play(&mut self, idx: i8) {
        let u_idx = idx as usize;

        let old_score = self.score;
        let filled_idx = self.filled as usize;
        unsafe {
            *self.history.get_unchecked_mut(filled_idx) = idx;
            *self.cells.get_unchecked_mut(u_idx) = self.next_move;
        }
        self.filled += 1;
        self.mask &= !(1 << u_idx);

        // 1. Handle new piece safety
        let val_idx = val_to_zobrist_idx(self.next_move);
        let safe_immediately = unsafe { *self.open_count.get_unchecked(u_idx) == 0 };
        if safe_immediately {
            self.score += self.next_move as i16;
        }

        // 2. Update neighbors and their safety
        let count = unsafe { *NEIGHBOR_COUNTS.get_unchecked(u_idx) as usize };
        let mut safe_neighbors_n_idx = [0usize; 6];
        let mut safe_neighbors_val_idx = [0usize; 6];
        let mut safe_neighbors_count = 0;

        for i in 0..count {
            let n_idx = unsafe { *NEIGHBORS.get_unchecked(u_idx).get_unchecked(i) as usize };
            unsafe {
                let ptr = self.open_count.get_unchecked_mut(n_idx);
                *ptr -= 1;
                *self.placed_neighbors_sum.get_unchecked_mut(n_idx) += self.next_move as i16;

                if *ptr == 0 {
                    let n_val = *self.cells.get_unchecked(n_idx);
                    if n_val != 0 {
                        self.score += n_val as i16;
                        *safe_neighbors_n_idx.get_unchecked_mut(safe_neighbors_count) = n_idx;
                        *safe_neighbors_val_idx.get_unchecked_mut(safe_neighbors_count) = val_to_zobrist_idx(n_val);
                        safe_neighbors_count += 1;
                    }
                }
            }
        }

        // 3. Update next move
        if self.next_move > 0 {
            self.next_move = -self.next_move;
        } else {
            self.next_move = -self.next_move + 1;
        }

        // 4. Update hashes in a single pass per symmetry
        let h_score_old = unsafe { *ZOBRIST_SCORE_TABLE.get_unchecked(score_to_zobrist_idx(old_score)) };
        let h_score_new = unsafe { *ZOBRIST_SCORE_TABLE.get_unchecked(score_to_zobrist_idx(self.score)) };
        let combined_score_xor = h_score_old ^ h_score_new;

        for s in 0..SYMMETRY_COUNT {
            let mut xor_val = combined_score_xor;

            // Step 1 XOR
            let mapped_u = unsafe { *SYM_MAPS.get_unchecked(s).get_unchecked(u_idx) as usize };
            if safe_immediately {
                xor_val ^= unsafe { *ZOBRIST_TABLE.get_unchecked(mapped_u).get_unchecked(SAFE_SENTINEL_IDX) };
            } else {
                xor_val ^= unsafe { *ZOBRIST_TABLE.get_unchecked(mapped_u).get_unchecked(val_idx) };
            }

            // Step 2 XOR (neighbors that became safe)
            for i in 0..safe_neighbors_count {
                let n_idx = unsafe { *safe_neighbors_n_idx.get_unchecked(i) };
                let n_val_idx = unsafe { *safe_neighbors_val_idx.get_unchecked(i) };
                let mapped_n = unsafe { *SYM_MAPS.get_unchecked(s).get_unchecked(n_idx) as usize };
                xor_val ^= unsafe { *SAFE_SWAP_TABLE.get_unchecked(mapped_n).get_unchecked(n_val_idx) };
            }

            unsafe {
                *self.hashes.get_unchecked_mut(s) ^= xor_val;
            }
        }
    }

    #[inline]
    pub fn undo(&mut self) {
        let old_score = self.score;

        self.filled -= 1;
        let idx = unsafe { *self.history.get_unchecked(self.filled as usize) };
        let u_idx = idx as usize;
        self.mask |= 1 << u_idx;

        // 1. Revert next move
        if self.next_move <= 0 {
            self.next_move = -self.next_move;
        } else {
            self.next_move = -(self.next_move - 1);
        }

        // 2. Revert neighbor safety
        let count = unsafe { *NEIGHBOR_COUNTS.get_unchecked(u_idx) as usize };
        let mut unsafe_neighbors_n_idx = [0usize; 6];
        let mut unsafe_neighbors_val_idx = [0usize; 6];
        let mut unsafe_neighbors_count = 0;

        for i in 0..count {
            let n_idx = unsafe { *NEIGHBORS.get_unchecked(u_idx).get_unchecked(i) as usize };
            unsafe {
                if *self.open_count.get_unchecked(n_idx) == 0 {
                    let n_val = *self.cells.get_unchecked(n_idx);
                    if n_val != 0 {
                        self.score -= n_val as i16;
                        *unsafe_neighbors_n_idx.get_unchecked_mut(unsafe_neighbors_count) = n_idx;
                        *unsafe_neighbors_val_idx.get_unchecked_mut(unsafe_neighbors_count) = val_to_zobrist_idx(n_val);
                        unsafe_neighbors_count += 1;
                    }
                }
                *self.open_count.get_unchecked_mut(n_idx) += 1;
                *self.placed_neighbors_sum.get_unchecked_mut(n_idx) -= self.next_move as i16;
            }
        }

        // 3. Handle piece removal
        let cell_val = unsafe { *self.cells.get_unchecked(u_idx) };
        let val_idx = val_to_zobrist_idx(cell_val);
        let safe_previously = unsafe { *self.open_count.get_unchecked(u_idx) == 0 };
        if safe_previously {
            self.score -= cell_val as i16;
        }

        // 4. Update hashes in a single pass per symmetry
        let h_score_old = unsafe { *ZOBRIST_SCORE_TABLE.get_unchecked(score_to_zobrist_idx(old_score)) };
        let h_score_new = unsafe { *ZOBRIST_SCORE_TABLE.get_unchecked(score_to_zobrist_idx(self.score)) };
        let combined_score_xor = h_score_old ^ h_score_new;

        for s in 0..SYMMETRY_COUNT {
            let mut xor_val = combined_score_xor;

            // Revert neighbor safety (step 2)
            for i in 0..unsafe_neighbors_count {
                let n_idx = unsafe { *unsafe_neighbors_n_idx.get_unchecked(i) };
                let n_val_idx = unsafe { *unsafe_neighbors_val_idx.get_unchecked(i) };
                let mapped_n = unsafe { *SYM_MAPS.get_unchecked(s).get_unchecked(n_idx) as usize };
                xor_val ^= unsafe { *SAFE_SWAP_TABLE.get_unchecked(mapped_n).get_unchecked(n_val_idx) };
            }

            // Revert piece removal (step 3)
            let mapped_u = unsafe { *SYM_MAPS.get_unchecked(s).get_unchecked(u_idx) as usize };
            if safe_previously {
                xor_val ^= unsafe { *ZOBRIST_TABLE.get_unchecked(mapped_u).get_unchecked(SAFE_SENTINEL_IDX) };
            } else {
                xor_val ^= unsafe { *ZOBRIST_TABLE.get_unchecked(mapped_u).get_unchecked(val_idx) };
            }

            unsafe {
                *self.hashes.get_unchecked_mut(s) ^= xor_val;
            }
        }

        unsafe {
            *self.cells.get_unchecked_mut(u_idx) = 0;
        }
    }

    #[inline(always)]
    pub fn is_game_over(&self) -> bool {
        self.filled as usize >= GAME_OVER_PLY
    }

    #[inline(always)]
    pub fn canonical_hash(&self) -> u64 {
        unsafe {
            let h0 = *self.hashes.get_unchecked(0);
            let h1 = *self.hashes.get_unchecked(1);
            let h2 = *self.hashes.get_unchecked(2);
            let h3 = *self.hashes.get_unchecked(3);
            let h4 = *self.hashes.get_unchecked(4);
            let h5 = *self.hashes.get_unchecked(5);

            let m01 = if h0 < h1 { h0 } else { h1 };
            let m23 = if h2 < h3 { h2 } else { h3 };
            let m45 = if h4 < h5 { h4 } else { h5 };

            let m0123 = if m01 < m23 { m01 } else { m23 };
            if m0123 < m45 { m0123 } else { m45 }
        }
    }
}
