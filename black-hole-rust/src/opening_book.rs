use std::fs::File;
use std::io::Read;
use std::path::Path;

pub struct SimpleRng {
    state: u64,
}

impl SimpleRng {
    pub fn new() -> Self {
        use std::time::SystemTime;
        let seed = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64;
        Self { state: if seed == 0 { 0x324f192b } else { seed } }
    }

    pub fn with_seed(seed: u64) -> Self {
        let mut actual_seed = seed;
        if actual_seed == 0 {
            use std::time::SystemTime;
            actual_seed = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos() as u64;
        }
        Self { state: if actual_seed == 0 { 0x324f192b } else { actual_seed } }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.state = x;
        x
    }

    pub fn choose<T: Clone>(&mut self, slice: &[T]) -> Option<T> {
        if slice.is_empty() {
            None
        } else {
            let idx = (self.next_u64() % slice.len() as u64) as usize;
            Some(slice[idx].clone())
        }
    }
}

#[derive(Clone, Debug)]
pub struct BookRecord {
    pub high: u64,
    pub low: u64,
    pub score: i8,
    pub ply: u8,
    pub move_scores: [i8; 21],
}

pub struct OpeningBook {
    records: Vec<BookRecord>,
    pub min_ply: i8,
    pub max_ply: i8,
}

fn encode_cells(cells: &[i8; 21], order: &[i8; 21]) -> u128 {
    let mut encoded: u128 = 0;
    for &index in order {
        let val = cells[index as usize] as i32;
        let encoded_val = (val + 10) as u128;
        encoded = (encoded << 5) | encoded_val;
    }
    encoded
}

impl OpeningBook {
    pub fn load<P: AsRef<Path>>(path: P) -> Result<Self, String> {
        let mut file = File::open(path).map_err(|e| format!("Failed to open book: {}", e))?;
        let mut buf = Vec::new();
        file.read_to_end(&mut buf).map_err(|e| format!("Failed to read book: {}", e))?;

        if buf.len() < 44 {
            return Err("Book file too small".to_string());
        }

        let magic = &buf[0..8];
        if magic != b"BHPYBK1\0" {
            return Err("Invalid magic bytes".to_string());
        }

        let version = u32::from_le_bytes(buf[8..12].try_into().unwrap());
        if version != 1 {
            return Err(format!("Unsupported version {}", version));
        }

        let min_ply = buf[28] as i8;
        let max_ply = buf[29] as i8;
        let count = u64::from_le_bytes(buf[36..44].try_into().unwrap()) as usize;

        let expected_size = 44 + count * 39;
        if buf.len() != expected_size {
            return Err(format!("Expected size {}, got {}", expected_size, buf.len()));
        }

        let mut records = Vec::with_capacity(count);
        for i in 0..count {
            let offset = 44 + i * 39;
            let record_buf = &buf[offset..offset + 39];
            let high = u64::from_le_bytes(record_buf[0..8].try_into().unwrap());
            let low = u64::from_le_bytes(record_buf[8..16].try_into().unwrap());
            let score = record_buf[16] as i8;
            let ply = record_buf[17];
            let mut move_scores = [0i8; 21];
            for m in 0..21 {
                move_scores[m] = record_buf[18 + m] as i8;
            }
            records.push(BookRecord {
                high,
                low,
                score,
                ply,
                move_scores,
            });
        }

        Ok(Self {
            records,
            min_ply,
            max_ply,
        })
    }

    pub fn lookup(&self, cells: &[i8; 21], ply: u8) -> Option<(BookRecord, usize)> {
        let ply_i8 = ply as i8;
        if ply_i8 < self.min_ply || ply_i8 > self.max_ply {
            return None;
        }

        for symmetry in 0..6 {
            let order = &crate::tables::INVERSE_SYM_MAPS[symmetry];
            let encoded = encode_cells(cells, order);
            let high = (encoded >> 64) as u64;
            let low = (encoded & 0xffffffffffffffff) as u64;

            if let Ok(idx) = self.records.binary_search_by(|r| {
                match r.high.cmp(&high) {
                    std::cmp::Ordering::Equal => r.low.cmp(&low),
                    other => other,
                }
            }) {
                return Some((self.records[idx].clone(), symmetry));
            }
        }

        None
    }

    pub fn choose_move(
        &self,
        board: &crate::board::Board,
        use_win_loss: bool,
        shuffle: bool,
        seed: u64,
    ) -> Option<(i8, i16)> {
        let (record, symmetry) = self.lookup(&board.cells, board.filled)?;
        let inverse = &crate::tables::INVERSE_SYM_MAPS[symmetry];
        let maximizing = board.next_move > 0;
        let mut best_value = None;
        let mut best_moves = Vec::new();

        for (canonical_move, &child_score) in record.move_scores.iter().enumerate() {
            if child_score == -128 {
                continue;
            }
            let live_move = inverse[canonical_move] as usize;
            if board.cells[live_move] != 0 {
                continue;
            }
            let value = if use_win_loss {
                if child_score > 0 {
                    1
                } else if child_score < 0 {
                    -1
                } else {
                    0
                }
            } else {
                child_score as i16
            };

            if let Some(best) = best_value {
                if (maximizing && value > best) || (!maximizing && value < best) {
                    best_value = Some(value);
                    best_moves.clear();
                    best_moves.push(live_move as i8);
                } else if value == best {
                    best_moves.push(live_move as i8);
                }
            } else {
                best_value = Some(value);
                best_moves.push(live_move as i8);
            }
        }

        if best_moves.is_empty() {
            return None;
        }

        let selected_move = if shuffle {
            let mut rng = SimpleRng::with_seed(seed);
            rng.choose(&best_moves)?
        } else {
            *best_moves.iter().min()?
        };

        let final_val = best_value.unwrap_or(0);
        Some((selected_move, final_val))
    }
}
