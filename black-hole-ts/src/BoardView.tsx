import React from 'react';
import { Board, around } from './black_hole_game';
import type { Hint } from './useSolverHints';
import './BlackHole.css';

interface BoardViewProps {
    board: Board;
    onCellClick: (row: number, col: number) => void;
    hints?: Map<string, Hint>;
    hintsPending?: boolean;
    showHintValues?: boolean;
    canPlay?: boolean;
}

const BoardView: React.FC<BoardViewProps> = ({ board, onCellClick, hints, hintsPending = false, showHintValues = false, canPlay = true }) => {
    let blackHoleRow = -1;
    let blackHoleCol = -1;
    const suckedInCells = new Set<string>();

    const gameOver = board.isGameOver();

    if (gameOver) {
        for (let i = 0; i < board.rows; i++) {
            for (let j = 0; j <= i; j++) {
                if (board.at(i, j) === 0) {
                    blackHoleRow = i;
                    blackHoleCol = j;
                    break;
                }
            }
        }
        if (blackHoleRow !== -1 && blackHoleCol !== -1) {
            for (const cell of around(blackHoleRow, blackHoleCol, board.rows)) {
                suckedInCells.add(`${cell.row}-${cell.col}`);
            }
        }
    }

    const renderCell = (row: number, col: number) => {
        const value = board.at(row, col);
        const cellKey = `${row}-${col}`;
        const isBlackHole = gameOver && row === blackHoleRow && col === blackHoleCol;
        const isSuckedIn = gameOver && suckedInCells.has(cellKey);

        let cellClass = 'empty';
        let displayValue = '';

        if (isBlackHole) {
            cellClass = 'black-hole';
        } else if (value !== 0) {
            cellClass = value > 0 ? 'player1' : 'player2';
            displayValue = Math.abs(value).toString();
        }

        if (isSuckedIn) {
            cellClass += ' sucked-in';
        }

        const hint = !gameOver && value === 0 ? hints?.get(cellKey) : undefined;
        // An empty cell still awaiting its score during a live search: show a
        // placeholder so the user sees the overlay filling in cell by cell.
        const hintPending = !gameOver && value === 0 && !hint && hintsPending;

        return (
            <div
                key={cellKey}
                className={`cell ${cellClass}${!canPlay && value === 0 ? ' disabled' : ''}`}
                aria-disabled={!canPlay && value === 0}
                onClick={() => onCellClick(row, col)}
            >
                {hint
                    ? (
                        <span className={`hint hint-${hint.result.toLowerCase()}`}>
                            <span className="hint-result">{hint.result}</span>
                            {showHintValues && hint.result !== "D" && (
                                <span className="hint-value">
                                    {hint.value > 0 ? `+${hint.value}` : hint.value}
                                </span>
                            )}
                        </span>
                    )
                    : hintPending
                        ? <span className="hint hint-pending" aria-label="computing hint">·</span>
                        : displayValue}
            </div>
        );
    };

    const renderBoard = () => {
        const rows = [];
        for (let i = 0; i < board.rows; i++) {
            const cellsInRow = [];
            for (let j = 0; j <= i; j++) {
                cellsInRow.push(renderCell(i, j));
            }
            rows.push(<div key={i} className="board-row">{cellsInRow}</div>);
        }
        return rows;
    };

    return (
        <div className="board">
            {renderBoard()}
        </div>
    );
};

export default BoardView;
