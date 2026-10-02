import {useEffect, useMemo, useRef, useState} from 'react';
import {Board} from './black_hole_game';
import BoardView from './BoardView';
import {analyzeCoaching, describeOutcome, verifiedCoachingMoves} from './coaching';
import type {CoachingMoment, CoachingMove, CoachingReview} from './coaching';
import {getSolverMoveScores} from './solverService';
import './Coaching.css';

const color = (player: 1 | 2) => player === 1 ? 'Blue' : 'Orange';

export default function Coaching({board: finalBoard, players, onBack, onPlay}: {
    board: Board; players: readonly (1 | 2)[]; onBack: () => void; onPlay: () => void;
}) {
    const [retry, setRetry] = useState(0);
    const [progress, setProgress] = useState<{board: Board; done: number; total: number; retry: number} | null>(null);
    const [result, setResult] = useState<{board: Board; retry: number; review?: CoachingReview | null; error?: string} | null>(null);
    const current = result?.board === finalBoard && result.retry === retry ? result : null;

    useEffect(() => {
        const controller = new AbortController();
        analyzeCoaching(finalBoard, players, getSolverMoveScores, {
            signal: controller.signal,
            onProgress: (done, total) => {
                if (!controller.signal.aborted) setProgress({board: finalBoard, done, total, retry});
            },
        }).then(review => {
            if (!controller.signal.aborted) setResult({board: finalBoard, retry, review});
        }).catch(() => {
            if (!controller.signal.aborted) setResult({board: finalBoard, retry,
                error: 'The ending couldn’t be checked. Check your connection and try again.'});
        });
        return () => controller.abort();
    }, [finalBoard, players, retry]);

    return <section className="coaching-screen" aria-label="Review one decision">
        <div className="coaching-heading"><button className="text-button" onClick={onBack}>← Back to game</button><p className="eyebrow">One decision to explore</p></div>
        {!current ? <div className="coaching-panel coaching-loading" role="status">
            <h1>Finding a moment to revisit…</h1><p>Checking a few late decisions against every legal alternative.</p>
            <p>{progress?.board === finalBoard && progress.retry === retry ? `${progress.done} / ${progress.total} positions checked` : 'Preparing the ending…'}</p>
            <p className="coaching-note">You can leave at any time. Your completed game stays as it was.</p>
        </div> : current.error ? <div className="coaching-panel" role="alert"><h1>Let’s try that again.</h1><p>{current.error}</p><button className="primary" onClick={() => setRetry(value => value + 1)}>Retry review</button></div>
            : current.review ? <Decision key={`${current.review.moment.moveNumber}-${retry}`} review={current.review} multiplePlayers={players.length > 1}/>
                : <div className="coaching-panel"><h1>No verified decision to show yet.</h1><p>This review checks only small endings with complete exact results. It couldn’t verify a suitable position in this game.</p><button className="secondary" onClick={() => setRetry(value => value + 1)}>Try review again</button></div>}
        <div className="coaching-actions"><button className="secondary" onClick={onBack}>Back to game</button><button className="primary" onClick={onPlay}>Play again</button></div>
    </section>;
}

function Decision({review, multiplePlayers}: {review: CoachingReview; multiplePlayers: boolean}) {
    const moment = review.moment;
    const [revealed, setRevealed] = useState(false);
    const [training, setTraining] = useState(false);
    const [attempt, setAttempt] = useState<CoachingMove | null>(null);
    const [view, setView] = useState<'before' | 'played' | 'best'>('best');
    const [example, setExample] = useState(false);
    const boardContainer = useRef<HTMLDivElement>(null);
    const selected = view === 'played' ? moment.played : moment.best;
    const displayBoard = useMemo(() => {
        if (!revealed || view === 'before') return moment.board;
        return moment.board.play(selected.row, selected.col);
    }, [revealed, view, moment, selected]);
    const attemptBoard = useMemo(() => attempt ? moment.board.play(attempt.row, attempt.col) : moment.board, [attempt, moment]);
    const shownBoard = !revealed && training ? attemptBoard : displayBoard;
    const perspective = moment.player === 1 ? 1 : -1;
    const bestAttempt = attempt !== null && attempt.score * perspective === moment.best.score * perspective;
    const playerColor = color(moment.player);
    const moveLabel = multiplePlayers ? `${playerColor}’s move` : 'Your move';

    useEffect(() => {
        if (!training || attempt || revealed) return;
        boardContainer.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll: true});
        boardContainer.current?.scrollIntoView({block: 'center'});
    }, [training, attempt, revealed]);

    function reveal() { setRevealed(true); setTraining(false); setExample(false); setView('best'); }
    function retryPosition() { setRevealed(false); setTraining(true); setAttempt(null); setExample(false); }
    function choose(row: number, col: number) {
        if (!training || attempt || revealed) return;
        const move = moment.moves.find(move => move.row === row && move.col === col);
        if (move) setAttempt(move);
    }

    return <>
        <div className="coaching-intro"><h1>{review.kind === 'improvement' ? 'A different way to finish.' : 'A strong move worth revisiting.'}</h1>
            <p>Move {moment.moveNumber} · <span className={`coaching-player coaching-player-${moment.player}`}>{playerColor}</span> places {Math.abs(moment.board.nextMove())}.</p>
            {!revealed && <p>{training ? 'Choose a space. Can you find a move that keeps the best possible result?' : review.kind === 'best-play' ? 'Your checked endgame moves kept the best available results. Revisit one of those choices.' : 'Try this endgame decision for yourself, then compare the two choices.'}</p>}
        </div>
        {revealed && <div className="coaching-tabs" role="group" aria-label="Compare this decision">
            <button className="secondary" aria-pressed={view === 'before'} onClick={() => {setView('before'); setExample(false);}}>Before the move</button>
            <button className="secondary" aria-pressed={view === 'played'} onClick={() => {setView('played'); setExample(false);}}>{moveLabel}</button>
            <button className="secondary" aria-pressed={view === 'best'} onClick={() => {setView('best'); setExample(false);}}>{review.kind === 'best-play' ? 'Verified best move' : 'Stronger alternative'}</button>
        </div>}
        <div className="coaching-board" ref={boardContainer}><BoardView board={shownBoard} canPlay={training && !attempt && !revealed} onCellClick={choose}
            suggestedCell={revealed && view === 'before' ? `${moment.best.row}-${moment.best.col}` : undefined}/></div>
        {!revealed && attempt && <div className="coaching-panel" role="status" aria-live="polite">
            <h2>{bestAttempt ? 'You found a best move!' : 'There is a stronger choice.'}</h2>
            <p>{playerColor}: {describeOutcome(attempt.score, moment.player)}, with best play from here.</p>
            {!bestAttempt && <p>Another legal move can keep a better outcome. Try again, or reveal the comparison.</p>}
            {bestAttempt && <p>Any move tied for the best exact result counts.</p>}
        </div>}
        {revealed && <div className="coaching-panel" aria-live="polite">
            <h2>{view === 'before' ? 'Compare the choices' : view === 'played' ? moveLabel : review.kind === 'best-play' ? 'An optimal choice' : 'The alternative'}</h2>
            {view !== 'before' && <p><strong>{playerColor}: {describeOutcome(selected.score, moment.player)}</strong>, with best play from here.</p>}
            <p>{moment.explanation}</p>
            <p className="coaching-note">Outcomes assume best play by both sides from this position. Your actual game may have ended differently.</p>
        </div>}
        <div className="coaching-actions">
            {!revealed && !training && <button className="primary" onClick={retryPosition}>Try this position</button>}
            {!revealed && <button className={training ? 'secondary' : 'text-button'} onClick={reveal}>Show the move</button>}
            {(revealed || attempt) && <button className="secondary" onClick={retryPosition}>Try again</button>}
            {revealed && view !== 'before' && <button className="secondary" aria-expanded={example} onClick={() => setExample(value => !value)}>{example ? 'Hide example ending' : 'Step through an example ending'}</button>}
        </div>
        {example && revealed && view !== 'before' && <Continuation key={view} board={displayBoard} moment={moment}/>}
    </>;
}

function Continuation({board: firstBoard, moment}: {board: Board; moment: CoachingMoment}) {
    const [retry, setRetry] = useState(0);
    const [step, setStep] = useState(0);
    const [result, setResult] = useState<{retry: number; boards: Board[]; error?: string} | null>(null);
    const current = result?.retry === retry ? result : null;
    const positions = current?.boards ?? [firstBoard];
    const board = positions[Math.min(step, positions.length - 1)];

    useEffect(() => {
        const controller = new AbortController();
        const run = async () => {
            let board = firstBoard;
            const boards = [board];
            while (!board.isGameOver()) {
                if (controller.signal.aborted) return;
                const moves = verifiedCoachingMoves(board, await getSolverMoveScores(board));
                if (controller.signal.aborted) return;
                if (!moves?.length) throw new Error('The exact comparison was incomplete.');
                const sign = board.nextMove() > 0 ? 1 : -1;
                const best = moves.reduce((best, move) => (move.score - best.score) * sign > 0 ? move : best);
                board = board.play(best.row, best.col);
                boards.push(board);
            }
            if (!controller.signal.aborted) setResult({retry, boards});
        };
        run().catch(() => {
            if (!controller.signal.aborted) setResult({retry, boards: [firstBoard],
                error: 'This example couldn’t be prepared. Please try again.'});
        });
        return () => controller.abort();
    }, [firstBoard, retry]);

    const scores = board.isGameOver() ? board.scores() : null;
    return <section className="coaching-example" aria-label="Example ending with best play">
        <p className="eyebrow">Example ending · Best play by both sides</p>
        <h2>One way this position can finish.</h2>
        <p className="coaching-note">This is a verified example continuation, separate from your actual game history. Other equally good moves may exist.</p>
        {!current ? <p role="status">Preparing the example…</p> : current.error ? <div role="alert"><p>{current.error}</p><button className="secondary" onClick={() => {setStep(0); setRetry(value => value + 1);}}>Retry example</button></div> : null}
        <BoardView board={board} canPlay={false} onCellClick={() => {}}/>
        <div className="coaching-step-controls" aria-label="Example move controls">
            <button className="secondary" disabled={step === 0 || !current || !!current.error} onClick={() => setStep(value => value - 1)}>Previous</button>
            <span role="status">{step} / {Math.max(0, positions.length - 1)}</span>
            <button className="secondary" disabled={!current || !!current.error || step >= positions.length - 1} onClick={() => setStep(value => value + 1)}>Next</button>
        </div>
        {scores && <p role="status">Example final safe points: <span className="coaching-player-1">Blue {scores.player1}</span> · <span className="coaching-player-2">Orange {scores.player2}</span>. {color(moment.player)}: {describeOutcome(scores.player1 - scores.player2, moment.player)}.</p>}
    </section>;
}
