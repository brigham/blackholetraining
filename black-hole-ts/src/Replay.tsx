import { useState } from 'react';
import { Board } from './black_hole_game';
import BoardView from './BoardView';
import { shareBoard } from './shareLinks';
import './Replay.css';

interface ReplayProps {
    board: Board;
    onBack: () => void;
    onPlay?: () => void;
}

export default function Replay({ board: finalBoard, onBack, onPlay }: ReplayProps) {
    const [step, setStep] = useState(0);
    const [shareMessage, setShareMessage] = useState('');
    let board = finalBoard;
    for (let i = finalBoard.filled; i > step; i--) board = board.undoMove();
    const scores = board.scores();
    const finished = step === finalBoard.filled;
    const result = scores.player1 === scores.player2 ? 'A draw' : `${scores.player1 > scores.player2 ? 'Blue' : 'Orange'} wins by ${Math.abs(scores.player1 - scores.player2)}`;
    const handleShare = async () => {
        try {
            const status = await shareBoard('replay', finalBoard);
            setShareMessage(status === 'copied' ? 'Replay link copied.' : 'Replay shared.');
        } catch (error) {
            setShareMessage(error instanceof Error ? error.message : 'Could not share this replay.');
        }
    };
    return (
        <section className="replay-screen">
            <button className="replay-back" onClick={onBack}>← Home</button>
            <p className="replay-eyebrow">A game worth sharing</p>
            <h1>Black Hole replay</h1>
            <p className="replay-status" aria-live="polite">{board.isGameOver() ? result : step === 0 ? 'Every game begins with an empty board.' : `Move ${step}: ${step % 2 === 1 ? 'Blue' : 'Orange'} placed ${Math.ceil(step / 2)}.`}</p>
            <BoardView board={board} onCellClick={() => {}} canPlay={false} />
            <div className="replay-controls" aria-label="Replay controls">
                <button onClick={() => setStep(0)} disabled={step === 0} aria-label="First position">↤</button>
                <button onClick={() => setStep(step - 1)} disabled={step === 0}>Previous</button>
                <span>{step} / {finalBoard.filled}</span>
                <button onClick={() => setStep(step + 1)} disabled={finished}>Next</button>
                <button onClick={() => setStep(finalBoard.filled)} disabled={finished} aria-label="Last position">↦</button>
            </div>
            <label className="replay-timeline">Move <input aria-label="Replay move" type="range" min="0" max={finalBoard.filled} value={step} onChange={event => setStep(Number(event.target.value))} /></label>
            {board.isGameOver() && <p>Safe points: <span className="replay-blue">Blue {scores.player1}</span> · <span className="replay-orange">Orange {scores.player2}</span></p>}
            <div className="replay-actions"><button onClick={handleShare}>Share replay</button>{onPlay && <button onClick={onPlay}>Play your own game</button>}</div>
            <p role="status" className="replay-share-status">{shareMessage}</p>
        </section>
    );
}
