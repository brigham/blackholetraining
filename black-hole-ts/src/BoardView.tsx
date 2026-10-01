import React, { useState, useEffect } from 'react';
import { Board, around } from './black_hole_game';
import type { Hint } from './useSolverHints';
import './BlackHole.css';

interface BoardViewProps {
    board: Board;
    onCellClick: (row: number, col: number) => void;
    hints?: Map<string, Hint>;
    hintsPending?: boolean;
    numericOverlay?: 'off' | 'margins' | 'cellpoints' | 'selfharm';
    canPlay?: boolean;
}

const BoardView: React.FC<BoardViewProps> = ({ board, onCellClick, hints, hintsPending = false, numericOverlay = 'off', canPlay = true }) => {
    const showHintValues = numericOverlay === 'margins';
    const [previewCell, setPreviewCell] = useState<{ row: number, col: number } | null>(null);

    useEffect(() => {
        setPreviewCell(null);
    }, [board]);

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

    const previewBoard = (() => {
        if (!previewCell) return board;
        try {
            return board.play(previewCell.row, previewCell.col);
        } catch {
            return board;
        }
    })();

    const getCellPointInfo = (row: number, col: number) => {
        let sumRed = 0;   // Player 1 (positive values)
        let sumBlue = 0;  // Player 2 (negative values)

        for (const neighbor of around(row, col, previewBoard.rows)) {
            const val = previewBoard.at(neighbor.row, neighbor.col);
            if (val > 0) {
                sumRed += val;
            } else if (val < 0) {
                sumBlue += Math.abs(val);
            }
        }

        if (sumRed > sumBlue) {
            const diff = sumRed - sumBlue;
            return { value: -diff, playerClass: 'player1' };
        } else if (sumBlue > sumRed) {
            const diff = sumBlue - sumRed;
            return { value: -diff, playerClass: 'player2' };
        } else {
            return { value: 0, playerClass: 'equal' };
        }
    };

    // Self-harm score: for each empty neighbor n of (row,col), sums the absolute
    // values of P2 pieces adjacent to n minus those of P1 pieces adjacent to n.
    // A positive score means placing here forces P2's pieces into unfavorable
    // containment duty; negative means it benefits P2.
    const getSelfHarmInfo = (row: number, col: number) => {
        let total = 0;
        for (const neighbor of around(row, col, board.rows)) {
            if (board.at(neighbor.row, neighbor.col) !== 0) continue;
            for (const m of around(neighbor.row, neighbor.col, board.rows)) {
                if (m.row === row && m.col === col) continue;
                const val = board.at(m.row, m.col);
                if (val < 0) total += Math.abs(val);
                else if (val > 0) total -= val;
            }
        }
        if (total > 0) return { value: total, playerClass: 'player1' };
        if (total < 0) return { value: total, playerClass: 'player2' };
        return { value: 0, playerClass: 'equal' };
    };

    const renderCell = (row: number, col: number) => {
        const value = board.at(row, col);
        const cellKey = `${row}-${col}`;
        const isBlackHole = gameOver && row === blackHoleRow && col === blackHoleCol;
        const isSuckedIn = gameOver && suckedInCells.has(cellKey);

        const isPreview = previewCell && previewCell.row === row && previewCell.col === col;

        let cellClass = 'empty';
        let displayValue = '';

        if (isBlackHole) {
            cellClass = 'black-hole';
        } else if (value !== 0) {
            cellClass = value > 0 ? 'player1' : 'player2';
            displayValue = Math.abs(value).toString();
        } else if (isPreview) {
            const previewVal = previewBoard.at(row, col);
            cellClass = previewVal > 0 ? 'player1 preview' : 'player2 preview';
            displayValue = Math.abs(previewVal).toString();
        }

        if (isSuckedIn) {
            cellClass += ' sucked-in';
        }

        const hint = !gameOver && value === 0 && !isPreview ? hints?.get(cellKey) : undefined;
        // An empty cell still awaiting its score during a live search: show a
        // placeholder so the user sees the overlay filling in cell by cell.
        const hintPending = !gameOver && value === 0 && !isPreview && !hint && hintsPending;

        const cellPointInfo = (!gameOver && value === 0 && !isPreview && numericOverlay === 'cellpoints')
            ? getCellPointInfo(row, col)
            : null;

        const selfHarmInfo = (!gameOver && value === 0 && !isPreview && numericOverlay === 'selfharm')
            ? getSelfHarmInfo(row, col)
            : null;

        const numericInfo = cellPointInfo ?? selfHarmInfo;

        // Detect touch device
        const isTouchDevice = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
        const requiresTouchConfirmation = isTouchDevice && numericOverlay === 'cellpoints';

        const handleCellClickInternal = () => {
            if (!canPlay || gameOver || value !== 0) {
                return;
            }

            if (requiresTouchConfirmation) {
                if (previewCell && previewCell.row === row && previewCell.col === col) {
                    onCellClick(row, col);
                    setPreviewCell(null);
                } else {
                    setPreviewCell({ row, col });
                }
            } else {
                onCellClick(row, col);
                setPreviewCell(null);
            }
        };

        const handleMouseEnter = () => {
            if (!isTouchDevice && canPlay && !gameOver && value === 0) {
                setPreviewCell({ row, col });
            }
        };

        const handleMouseLeave = () => {
            if (!isTouchDevice && previewCell && previewCell.row === row && previewCell.col === col) {
                setPreviewCell(null);
            }
        };

        return (
            <div
                key={cellKey}
                className={`cell ${cellClass}${!canPlay && value === 0 ? ' disabled' : ''}`}
                role="button"
                tabIndex={canPlay && !gameOver && value === 0 ? 0 : -1}
                aria-label={`Row ${row + 1}, space ${col + 1}: ${isBlackHole ? 'black hole' : value === 0 ? 'empty' : `${value > 0 ? 'Red' : 'Blue'} ${Math.abs(value)}`}`}
                aria-disabled={!canPlay || gameOver || value !== 0}
                onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        handleCellClickInternal();
                    }
                }}
                onClick={handleCellClickInternal}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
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
                            {numericInfo && (
                                <span className={`hint-value cell-value-${numericInfo.playerClass}`}>
                                    {numericInfo.value}
                                </span>
                            )}
                        </span>
                    )
                    : hintPending
                        ? <span className="hint hint-pending" aria-label="computing hint">·</span>
                        : numericInfo
                            ? <span className={`cell-value-centered cell-value-${numericInfo.playerClass}`}>{numericInfo.value}</span>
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
