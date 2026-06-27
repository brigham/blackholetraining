export class OutOfBoundsError extends Error {
    constructor(message?: string) {
        super(message);
        this.name = 'OutOfBoundsError';
    }
}

export class FilledCellError extends Error {
    constructor(message?: string) {
        super(message);
        this.name = 'FilledCellError';
    }
}

export class GameOverError extends Error {
    constructor(message?: string) {
        super(message);
        this.name = 'GameOverError';
    }
}

export class GameInProgressError extends Error {
    constructor(message?: string) {
        super(message);
        this.name = 'GameInProgressError';
    }
}

export const DEFAULT_BOARD_ROWS = 6;

export class Board {
    private readonly _cells: ReadonlyArray<ReadonlyArray<number>>;
    private readonly _filled: number;
    private readonly _sparse_scoring: boolean;

    constructor(
        rows: number = DEFAULT_BOARD_ROWS,
        cells?: ReadonlyArray<ReadonlyArray<number>>,
        filled: number = 0,
        sparseScoring: boolean = false
    ) {
        if (cells) {
            this._cells = cells;
        } else {
            const initialCells: number[][] = [];
            for (let i = 1; i <= rows; i++) {
                initialCells.push(new Array(i).fill(0));
            }
            this._cells = initialCells;
        }
        this._filled = filled;
        this._sparse_scoring = sparseScoring;
    }

    /** Number of rows on the (triangular) board. */
    public get rows(): number {
        return this._cells.length;
    }

    /** Total number of cells on the board. */
    public get cellCount(): number {
        return this._cells.length * (this._cells.length + 1) / 2;
    }

    /** Number of cells filled so far. */
    public get filled(): number {
        return this._filled;
    }

    /** Whether this board uses sparse ("black hole") scoring. */
    public get sparseScoring(): boolean {
        return this._sparse_scoring;
    }

    public nextMove(): number {
        if (this._filled % 2 === 0) {
            return Math.floor(this._filled / 2) + 1;
        }
        return -(Math.floor(this._filled / 2) + 1);
    }

    private _isValid(row: number, col: number): boolean {
        return (0 <= row && row < this._cells.length) && (0 <= col && col <= row);
    }

    public play(row: number, col: number): Board {
        if (!this._isValid(row, col)) {
            throw new OutOfBoundsError();
        }

        if (this._cells[row][col] !== 0) {
            throw new FilledCellError();
        }

        if (this.isGameOver()) {
            throw new GameOverError();
        }

        const cells: number[][] = [];
        for (let i = 0; i < this._cells.length; i++) {
            if (i === row) {
                const newRow = [...this._cells[i]];
                newRow[col] = this.nextMove();
                cells.push(newRow);
            } else {
                cells.push([...this._cells[i]]);
            }
        }

        return new Board(this.rows, cells, this._filled + 1, this._sparse_scoring);
    }

    public at(row: number, col: number): number {
        if (!this._isValid(row, col)) {
            throw new OutOfBoundsError();
        }
        return this._cells[row][col];
    }

    /**
     * Returns the board with the most recently placed piece removed (a no-op on
     * an empty board). Move order is recoverable from the piece magnitudes —
     * players alternate +1, -1, +2, -2, … — so the piece placed last is the one
     * whose ply index is `filled - 1`. This lets undo reconstruct earlier
     * positions from the board alone, with no separate move-history stack to
     * drift out of sync.
     */
    public undoMove(): Board {
        if (this._filled === 0) {
            return this;
        }
        const lastPly = this._filled - 1;
        const magnitude = Math.floor(lastPly / 2) + 1;
        const lastValue = lastPly % 2 === 0 ? magnitude : -magnitude;

        const cells = this._cells.map((row) => [...row]);
        for (let row = 0; row < cells.length; row++) {
            for (let col = 0; col <= row; col++) {
                if (cells[row][col] === lastValue) {
                    cells[row][col] = 0;
                    return new Board(this.rows, cells, this._filled - 1, this._sparse_scoring);
                }
            }
        }
        // The board is inconsistent with its filled count; leave it unchanged.
        return this;
    }

    public isGameOver(): boolean {
        return this._filled >= this.cellCount - 1;
    }

    private _lockedInScore(): { player1: number, player2: number } {
        /** Returns score for all cells that are "locked-in": they have no empty neighbors. */
        let player1Score = 0;
        let player2Score = 0;
        for (let i = 0; i < this._cells.length; i++) {
            for (let j = 0; j <= i; j++) {
                if (this._cells[i][j] === 0) {
                    continue;
                }
                let isLockedIn = true;
                for (const cell of around(i, j, this.rows)) {
                    if (this._cells[cell.row][cell.col] === 0) {
                        isLockedIn = false;
                        break;
                    }
                }

                if (isLockedIn) {
                    if (this._cells[i][j] > 0) {
                        player1Score += this._cells[i][j];
                    } else if (this._cells[i][j] < 0) {
                        player2Score += Math.abs(this._cells[i][j]);
                    }
                }
            }
        }
        return { player1: player1Score, player2: player2Score };
    }

    public lockedInDiff(): number {
        const { player1, player2 } = this._lockedInScore();
        return player1 - player2;
    }

    /**
     * Whether the piece at (row, col) is "safe"/"locked-in": it is occupied and
     * has no empty neighbor, so its value can no longer change hands. Empty cells
     * are never safe. Useful for the safe-piece banking visualization.
     */
    public isSafe(row: number, col: number): boolean {
        if (this.at(row, col) === 0) {
            return false;
        }
        for (const cell of around(row, col, this.rows)) {
            if (this._cells[cell.row][cell.col] === 0) {
                return false;
            }
        }
        return true;
    }

    public scores(): { player1: number, player2: number } {
        if (this._sparse_scoring && !this.isGameOver()) {
            throw new GameInProgressError();
        }

        if (!this._sparse_scoring) {
            return this._lockedInScore();
        }

        let row = -1;
        let col = -1;

        for (let i = 0; i < this._cells.length; i++) {
            let found = false;
            for (let j = 0; j <= i; j++) {
                if (this._cells[i][j] === 0) {
                    row = i;
                    col = j;
                    found = true;
                    break;
                }
            }
            if (found) {
                break;
            }
        }

        if (row === -1) {
            throw new Error("no unfilled cell");
        }

        let player1Score = 0;
        let player2Score = 0;

        for (const cell of around(row, col, this.rows)) {
            const val = this._cells[cell.row][cell.col];
            if (val > 0) {
                player2Score += val; // Player 2 gets points for sucking Player 1 in
            } else if (val < 0) {
                player1Score += Math.abs(val); // Player 1 gets points for sucking Player 2 in
            }
        }

        return { player1: player1Score, player2: player2Score };
    }
}

export interface Cell {
    row: number;
    col: number;
}

export function* around(row: number, col: number, rows: number = DEFAULT_BOARD_ROWS): Generator<Cell> {
    if (row - 1 >= 0) {
        if (col - 1 >= 0) {
            yield { row: row - 1, col: col - 1 };
        }
        if (col <= row - 1) {
            yield { row: row - 1, col: col };
        }
    }

    if (col - 1 >= 0) {
        yield { row: row, col: col - 1 };
    }

    if (col + 1 <= row) {
        yield { row: row, col: col + 1 };
    }

    if (row + 1 < rows) {
        yield { row: row + 1, col: col };
        if (col + 1 <= row + 1) {
            yield { row: row + 1, col: col + 1 };
        }
    }
}
