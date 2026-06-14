import React from 'react';
import { Board, around } from './black_hole_game';
import './BlackHole.css';

interface BoardViewProps {
    board: Board;
    onCellClick: (row: number, col: number) => void;
}

const BoardView: React.FC<BoardViewProps> = ({ board, onCellClick }) => {
    let blackHoleRow = -1;
    let blackHoleCol = -1;
    let suckedInCells = new Set<string>();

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

        return (
            <div
                key={cellKey}
                className={`cell ${cellClass}`}
                onClick={() => onCellClick(row, col)}
            >
                {displayValue}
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
