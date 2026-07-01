import React from 'react';
import {Board} from './black_hole_game';
import type {Hint} from './useSolverHints';
import './BlackHole.css';
import BoardView from './BoardView';

interface BlackHoleGameProps {
    board: Board;
    setBoard: React.Dispatch<React.SetStateAction<Board>>;
    playerNames: [string, string];
    showUndoButton?: boolean;
    /** The human's player number (1 or 2), or undefined when both sides are human. */
    humanPlayer?: 1 | 2;
    hints?: Map<string, Hint>;
    /** A live hint search is in progress; show placeholders on unresolved cells. */
    hintsPending?: boolean;
    /** Which numeric overlay to show on empty cells. */
    numericOverlay?: 'off' | 'margins' | 'cellpoints' | 'selfharm';
    canPlay?: boolean;
}

const BlackHoleGame: React.FC<BlackHoleGameProps> = ({board, setBoard, playerNames, showUndoButton, humanPlayer, hints, hintsPending, numericOverlay, canPlay = true}) => {
    const getPlayer1Name = () => `${playerNames[0]} (Red)`;
    const getPlayer2Name = () => `${playerNames[1]} (Blue)`;

    const gameOver = board.isGameOver();

    const handleCellClick = (row: number, col: number) => {
        if (!canPlay || gameOver || board.at(row, col) !== 0) {
            return;
        }

        try {
            setBoard(board.play(row, col));
        } catch (error) {
            console.error("Error making a move:", error);
            // Optionally, display an error to the user
        }
    };

    const handleRestart = () => {
        setBoard(new Board(board.rows));
    };

    const handleUndo = () => {
        if (board.filled === 0) {
            return;
        }
        // Always retract the latest ply. When there's an AI opponent, keep
        // retracting until it's the human's turn again, so undo never leaves the
        // AI to move (which would make it immediately replay).
        let target = board.undoMove();
        if (humanPlayer !== undefined) {
            while (target.filled > 0 && (target.nextMove() > 0 ? 1 : 2) !== humanPlayer) {
                target = target.undoMove();
            }
        }
        setBoard(target);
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
                // canPlay is false once the game is over, but undo must still
                // work then (taking back the final move); it's only unsafe
                // mid-AI-turn, which game-over isn't.
                <><button onClick={handleUndo} disabled={(!canPlay && !gameOver) || board.filled === 0}>Undo</button></>}
            <BoardView board={board} onCellClick={handleCellClick} hints={hints} hintsPending={hintsPending} numericOverlay={numericOverlay} canPlay={canPlay}/>
        </>
    );
};

export default BlackHoleGame;
