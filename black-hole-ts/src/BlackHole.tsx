import React, {useState} from 'react';
import {Board} from './black_hole_game';
import type {Hint} from './useSolverHints';
import './BlackHole.css';
import BoardView from './BoardView';

interface BlackHoleGameProps {
    board: Board;
    setBoard: React.Dispatch<React.SetStateAction<Board>>;
    playerNames: [string, string];
    showUndoButton?: boolean;
    hints?: Map<string, Hint>;
    canPlay?: boolean;
}

const BlackHoleGame: React.FC<BlackHoleGameProps> = ({board, setBoard, playerNames, showUndoButton, hints, canPlay = true}) => {
    const [history, setHistory] = useState<Board[]>([]);
    const getPlayer1Name = () => `${playerNames[0]} (Red)`;
    const getPlayer2Name = () => `${playerNames[1]} (Blue)`;

    const gameOver = board.isGameOver();

    const handleCellClick = (row: number, col: number) => {
        if (!canPlay || gameOver || board.at(row, col) !== 0) {
            return;
        }

        try {
            const newBoard = board.play(row, col);
            setBoard(newBoard);
            setHistory([...history, newBoard]);
        } catch (error) {
            console.error("Error making a move:", error);
            // Optionally, display an error to the user
        }
    };

    const handleRestart = () => {
        setBoard(new Board(board.rows));
        setHistory([]);
    };

    const handleUndo = () => {
        if (history.length > 1) {
            const newBoard = history[history.length - 2];
            setBoard(newBoard);
            setHistory(history.slice(0, -1));
        } else {
            handleRestart();
        }
    }

    const scores: { player1: number, player2: number } | null = (() => {
        try {
            return board.scores();
        } catch {
            return null;
        }
    })();

    const scoreDisplay = scores
        ? (
            <div className="scores">
                <p>{getPlayer1Name()}: {scores.player1}</p>
                <p>{getPlayer2Name()}: {scores.player2}</p>
            </div>
        )
        : (
            <div className="scores">
                <p>{getPlayer1Name()}: N/A</p>
                <p>{getPlayer2Name()}: N/A</p>
            </div>
        );

    let winnerDisplay = null;
    if (gameOver && scores) {
        if (scores.player1 > scores.player2) {
            winnerDisplay = <div className="winner">{getPlayer1Name()} Wins!</div>;
        } else if (scores.player2 > scores.player1) {
            winnerDisplay = <div className="winner">{getPlayer2Name()} Wins!</div>;
        } else {
            winnerDisplay = <div className="winner">It's a Tie!</div>;
        }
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
            {showUndoButton &&
                <><button onClick={handleUndo}>Undo</button></>}
            <BoardView board={board} onCellClick={handleCellClick} hints={hints} canPlay={canPlay}/>
        </>
    );
};

export default BlackHoleGame;
