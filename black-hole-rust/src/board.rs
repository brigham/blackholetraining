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
        }
    }

    #[inline]
    pub fn play(&mut self, idx: i8) {
        let u_idx = idx as usize;

        // 1. XOR out old score
        let h_score_old = ZOBRIST_SCORE_TABLE[score_to_zobrist_idx(self.score)];
        for s in 0..SYMMETRY_COUNT {
            self.hashes[s] ^= h_score_old;
        }

        self.history[self.filled as usize] = idx;
        self.cells[u_idx] = self.next_move;
        self.filled += 1;
        self.mask &= !(1 << u_idx);

        // 2. Handle new piece safety
        let val_idx = val_to_zobrist_idx(self.next_move);
        if self.open_count[u_idx] == 0 {
            // Piece is safe immediately
            self.score += self.next_move as i16;
            for s in 0..SYMMETRY_COUNT {
                let mapped = SYM_MAPS[s][u_idx] as usize;
                self.hashes[s] ^= ZOBRIST_TABLE[mapped][SAFE_SENTINEL_IDX];
            }
        } else {
            // Piece is still open
            for s in 0..SYMMETRY_COUNT {
                let mapped = SYM_MAPS[s][u_idx] as usize;
                self.hashes[s] ^= ZOBRIST_TABLE[mapped][val_idx];
            }
        }

        // 3. Update neighbors and their safety
        let count = NEIGHBOR_COUNTS[u_idx] as usize;
        for i in 0..count {
            let n_idx = NEIGHBORS[u_idx][i] as usize;
            self.open_count[n_idx] -= 1;

            if self.open_count[n_idx] == 0 {
                // Neighbor just became safe!
                let n_val = self.cells[n_idx];
                if n_val != 0 {
                    self.score += n_val as i16;
                    let n_val_idx = val_to_zobrist_idx(n_val);
                    for s in 0..SYMMETRY_COUNT {
                        let mapped = SYM_MAPS[s][n_idx] as usize;
                        self.hashes[s] ^= SAFE_SWAP_TABLE[mapped][n_val_idx];
                    }
                }
            }
        }

        // 4. Update next move
        if self.next_move > 0 {
            self.next_move = -self.next_move;
        } else {
            self.next_move = -self.next_move + 1;
        }

        // 5. XOR in new score
        let h_score_new = ZOBRIST_SCORE_TABLE[score_to_zobrist_idx(self.score)];
        for s in 0..SYMMETRY_COUNT {
            self.hashes[s] ^= h_score_new;
        }
    }

    #[inline]
    pub fn undo(&mut self) {
        // 1. XOR out old score
        let h_score_old = ZOBRIST_SCORE_TABLE[score_to_zobrist_idx(self.score)];
        for s in 0..SYMMETRY_COUNT {
            self.hashes[s] ^= h_score_old;
        }

        self.filled -= 1;
        let idx = self.history[self.filled as usize];
        let u_idx = idx as usize;
        self.mask |= 1 << u_idx;

        // 2. Revert next move
        if self.next_move <= 0 {
            self.next_move = -self.next_move;
        } else {
            self.next_move = -(self.next_move - 1);
        }

        // 3. Revert neighbor safety
        let count = NEIGHBOR_COUNTS[u_idx] as usize;
        for i in 0..count {
            let n_idx = NEIGHBORS[u_idx][i] as usize;
            if self.open_count[n_idx] == 0 {
                // Neighbor was safe, now becoming open
                let n_val = self.cells[n_idx];
                if n_val != 0 {
                    self.score -= n_val as i16;
                    let n_val_idx = val_to_zobrist_idx(n_val);
                    for s in 0..SYMMETRY_COUNT {
                        let mapped = SYM_MAPS[s][n_idx] as usize;
                        self.hashes[s] ^= SAFE_SWAP_TABLE[mapped][n_val_idx];
                    }
                }
            }
            self.open_count[n_idx] += 1;
        }

        // 4. Handle piece removal
        let cell_val = self.cells[u_idx];
        let val_idx = val_to_zobrist_idx(cell_val);
        if self.open_count[u_idx] == 0 {
            // Piece was safe
            self.score -= cell_val as i16;
            for s in 0..SYMMETRY_COUNT {
                let mapped = SYM_MAPS[s][u_idx] as usize;
                self.hashes[s] ^= ZOBRIST_TABLE[mapped][SAFE_SENTINEL_IDX];
            }
        } else {
            // Piece was open
            for s in 0..SYMMETRY_COUNT {
                let mapped = SYM_MAPS[s][u_idx] as usize;
                self.hashes[s] ^= ZOBRIST_TABLE[mapped][val_idx];
            }
        }

        self.cells[u_idx] = 0;

        // 5. XOR in new score
        let h_score_new = ZOBRIST_SCORE_TABLE[score_to_zobrist_idx(self.score)];
        for s in 0..SYMMETRY_COUNT {
            self.hashes[s] ^= h_score_new;
        }
    }

    #[inline(always)]
    pub fn is_game_over(&self) -> bool {
        self.filled as usize >= GAME_OVER_PLY
    }

    #[inline(always)]
    pub fn canonical_hash(&self) -> u64 {
        let mut min_hash = self.hashes[0];
        for s in 1..SYMMETRY_COUNT {
            if self.hashes[s] < min_hash {
                min_hash = self.hashes[s];
            }
        }
        min_hash
    }
}
