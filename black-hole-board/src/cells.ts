import { Board, around } from "./black_hole_game";

export type CellKind = "empty" | "player1" | "player2" | "black-hole";

export interface CellState {
    row: number;
    col: number;
    value: number;
    kind: CellKind;
    suckedIn: boolean;
    safe: boolean;
    /** Digit to display ("" for empty / black-hole cells). */
    label: string;
}

/** Locates the black hole (the single empty cell at game end) and its neighbors. */
export function blackHoleInfo(
    board: Board,
): { row: number; col: number; suckedIn: Set<string> } | null {
    if (!board.isGameOver()) return null;
    for (let r = 0; r < board.rows; r++) {
        for (let c = 0; c <= r; c++) {
            if (board.at(r, c) === 0) {
                const suckedIn = new Set<string>();
                for (const n of around(r, c, board.rows)) {
                    suckedIn.add(`${n.row}-${n.col}`);
                }
                return { row: r, col: c, suckedIn };
            }
        }
    }
    return null;
}

/** Derives per-cell render state for a board. */
export function computeCells(board: Board, showSafe: boolean): CellState[] {
    const hole = blackHoleInfo(board);
    const cells: CellState[] = [];
    for (let r = 0; r < board.rows; r++) {
        for (let c = 0; c <= r; c++) {
            const value = board.at(r, c);
            const isHole = hole !== null && hole.row === r && hole.col === c;
            let kind: CellKind;
            if (isHole) {
                kind = "black-hole";
            } else if (value > 0) {
                kind = "player1";
            } else if (value < 0) {
                kind = "player2";
            } else {
                kind = "empty";
            }
            cells.push({
                row: r,
                col: c,
                value,
                kind,
                suckedIn: hole !== null && hole.suckedIn.has(`${r}-${c}`),
                safe: showSafe && board.isSafe(r, c),
                label: kind === "player1" || kind === "player2" ? Math.abs(value).toString() : "",
            });
        }
    }
    return cells;
}

export function cellGroupClass(cell: CellState, clickable: boolean): string {
    return [
        "bhb-cell",
        `bhb-cell-${cell.kind}`,
        cell.suckedIn ? "bhb-cell-sucked-in" : "",
        cell.safe ? "bhb-cell-safe" : "",
        clickable ? "bhb-clickable" : "",
    ]
        .filter(Boolean)
        .join(" ");
}
