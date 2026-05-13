import React from 'react';
import { Board, around } from './black_hole_game';
import './BlackHole.css';

interface BlackHoleGameProps {
    board: Board;
    setBoard: (board: Board) => void;
    playerNames: [string, string];
}

const BlackHoleGame: React.FC<BlackHoleGameProps> = ({ board, setBoard, playerNames }) => {
    const getPlayer1Name = () => `${playerNames[0]} (Red)`;
    const getPlayer2Name = () => `${playerNames[1]} (Blue)`;

    const gameOver = board.isGameOver();

    let blackHoleRow = -1;
    let blackHoleCol = -1;
    let suckedInCells = new Set<string>();

    if (gameOver) {
        for (let i = 0; i < 6; i++) {
            for (let j = 0; j <= i; j++) {
                if (board.at(i, j) === 0) {
                    blackHoleRow = i;
                    blackHoleCol = j;
                    break;
                }
            }
        }
        if (blackHoleRow !== -1 && blackHoleCol !== -1) {
            for (const cell of around(blackHoleRow, blackHoleCol)) {
                suckedInCells.add(`${cell.row}-${cell.col}`);
            }
        }
    }

    const handleCellClick = (row: number, col: number) => {
        if (gameOver || board.at(row, col) !== 0) {
            return;
        }

        try {
            const newBoard = board.play(row, col);
            setBoard(newBoard);
        } catch (error) {
            console.error("Error making a move:", error);
            // Optionally, display an error to the user
        }
    };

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
                onClick={() => handleCellClick(row, col)}
            >
                {displayValue}
            </div>
        );
    };

    const renderBoard = () => {
        const rows = [];
        for (let i = 0; i < 6; i++) {
            const cellsInRow = [];
            for (let j = 0; j <= i; j++) {
                cellsInRow.push(renderCell(i, j));
            }
            rows.push(<div key={i} className="board-row">{cellsInRow}</div>);
        }
        return rows;
    };

    const handleRestart = () => {
        setBoard(new Board());
    };

    let scoreDisplay;
    let winnerDisplay = null;
    
    try {
        const scores = board.scores();
        scoreDisplay = (
            <div className="scores">
                <p>{getPlayer1Name()}: {scores.player1}</p>
                <p>{getPlayer2Name()}: {scores.player2}</p>
            </div>
        );
        if (gameOver) {
            if (scores.player1 > scores.player2) {
                winnerDisplay = <div className="winner">{getPlayer1Name()} Wins!</div>;
            } else if (scores.player2 > scores.player1) {
                winnerDisplay = <div className="winner">{getPlayer2Name()} Wins!</div>;
            } else {
                winnerDisplay = <div className="winner">It's a Tie!</div>;
            }
        }
    } catch (e) {
        scoreDisplay = (
            <div className="scores">
                <p>{getPlayer1Name()}: N/A</p>
                <p>{getPlayer2Name()}: N/A</p>
            </div>
        );
    }

    const nextValue = board.nextMove();
    const nextPlayer = nextValue > 0 ? getPlayer1Name() : getPlayer2Name();

    return (
        <>
            <div className="game-info">
                {gameOver ? (
                    <div>
                        <h2>Game Over!</h2>
                        {winnerDisplay}
                        {scoreDisplay}
                        <button onClick={handleRestart}>Play Again</button>
                    </div>
                ) : (
                    <div>
                        <h3>Next Move: {Math.abs(nextValue)} - {nextPlayer}</h3>
                        {scoreDisplay}
                    </div>
                )}
            </div>
            <div className="board">
                {renderBoard()}
            </div>
        </>
    );
};

export default BlackHoleGame;
