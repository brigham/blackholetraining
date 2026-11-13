import {useEffect, useMemo, useRef, useState} from 'react';
import {Board} from './black_hole_game';
import BoardView from './BoardView';
import {describeOutcome, verifiedCoachingMoves} from './coaching';
import type {CoachingMoment, CoachingMove, CoachingReview} from './coaching';
import {computeTerminalEnding} from './coachingAnalysis';
import {createReviewSolver} from './solverService';
import {COACH} from './features';
import './Coaching.css';

const color = (player: 1 | 2) => player === 1 ? 'Blue' : 'Orange';

export default function ReviewDecision({review, multiplePlayers, onExit, onExampleChange, initialAction}: {
    review: CoachingReview; multiplePlayers: boolean; onExit: () => void; initialAction: 'try' | 'show';
    onExampleChange: (active: boolean) => void;
}) {
    const moment = review.moment;
    const [revealed, setRevealed] = useState(initialAction === 'show');
    const [training, setTraining] = useState(initialAction === 'try');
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

    function reveal() { setRevealed(true); setTraining(false); setExample(false); onExampleChange(false); setView('best'); }
    function retryPosition() { setRevealed(false); setTraining(true); setAttempt(null); setExample(false); onExampleChange(false); }
    function choose(row: number, col: number) {
        if (!training || attempt || revealed) return;
        const move = moment.moves.find(move => move.row === row && move.col === col);
        if (move) setAttempt(move);
    }

    return <>
        <div className="coaching-intro"><h2>{review.kind === 'improvement' ? 'A stronger move.' : 'An optimal move.'}</h2>
            <p>Move {moment.moveNumber} · <span className={`coaching-player coaching-player-${moment.player}`}>{playerColor}</span> places {Math.abs(moment.board.nextMove())}.</p>
            {!revealed && <p>Choose a space. Can you find a move that keeps the best possible result?</p>}
        </div>
        {revealed && <div className="coaching-tabs" role="group" aria-label="Compare this decision">
            <button className="secondary" aria-pressed={view === 'before'} onClick={() => {setView('before'); setExample(false); onExampleChange(false);}}>Before the move</button>
            <button className="secondary" aria-pressed={view === 'played'} onClick={() => {setView('played'); setExample(false); onExampleChange(false);}}>{moveLabel}</button>
            <button className="secondary" aria-pressed={view === 'best'} onClick={() => {setView('best'); setExample(false); onExampleChange(false);}}>{review.kind === 'best-play' ? 'Verified best move' : 'Stronger alternative'}</button>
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
            <div className="coaching-badge-row">
                <h2>{view === 'before' ? 'Compare the choices' : view === 'played' ? moveLabel : review.kind === 'best-play' ? 'An optimal choice' : 'The alternative'}</h2>
                {COACH && review.kind === 'improvement' && moment.diagnosis && (
                    <>
                        <span className="badge-experimental">EXPERIMENTAL COACH</span>
                        <span className="badge-theme">{moment.diagnosis.theme}</span>
                    </>
                )}
            </div>
            {view !== 'before' && <p><strong>{playerColor}: {describeOutcome(selected.score, moment.player)}</strong>, with best play from here.</p>}
            <p>{moment.explanation}</p>
            {COACH && review.kind === 'improvement' && moment.diagnosis && (
                <div className="coaching-breakdown">
                    <div className="breakdown-item">
                        <span className="breakdown-label">Weakness Exposed</span>
                        <p>{moment.diagnosis.weaknessSummary}</p>
                    </div>
                    <div className="breakdown-item">
                        <span className="breakdown-label">Better Alternative</span>
                        <p>{moment.diagnosis.alternativeSummary}</p>
                    </div>
                </div>
            )}
            <p className="coaching-note">Outcomes assume best play by both sides from this position. Your actual game may have ended differently.</p>
        </div>}
        <div className="coaching-actions">
            <button className="text-button" onClick={onExit}>Return to replay</button>
            {!revealed && !training && <button className="primary" onClick={retryPosition}>Try this position</button>}
            {!revealed && <button className={training ? 'secondary' : 'text-button'} onClick={reveal}>Show the move</button>}
            {(revealed || attempt) && <button className="secondary" onClick={retryPosition}>Try again</button>}
            {revealed && view !== 'before' && <button className="secondary" aria-expanded={example} onClick={() => { onExampleChange(!example); setExample(!example); }}>{example ? 'Hide example ending' : 'Step through an example ending'}</button>}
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
        const solver = createReviewSolver();
        const run = async () => {
            let board = firstBoard;
            const boards = [board];
            while (!board.isGameOver()) {
                if (controller.signal.aborted) return;
                const moves = verifiedCoachingMoves(board, await solver.evaluate(board));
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
        }).finally(() => solver.dispose());
        return () => { controller.abort(); solver.dispose(); };
    }, [firstBoard, retry]);

    const scores = board.isGameOver() ? board.scores() : null;
    const terminalEnding = board.isGameOver() ? computeTerminalEnding(board) : null;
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
        {terminalEnding && (
            <div className="coaching-terminal-summary">
                <p><strong>Black Hole at row {terminalEnding.holeRow + 1}, space {terminalEnding.holeCol + 1}:</strong> {terminalEnding.swallowedBlue.length > 0 ? `Blue lost piece${terminalEnding.swallowedBlue.length > 1 ? 's' : ''} ${terminalEnding.swallowedBlue.map(p => p.value).join(', ')} (-${terminalEnding.blueLost})` : 'Blue lost 0'}{' · '}{terminalEnding.swallowedOrange.length > 0 ? `Orange lost piece${terminalEnding.swallowedOrange.length > 1 ? 's' : ''} ${terminalEnding.swallowedOrange.map(p => Math.abs(p.value)).join(', ')} (-${terminalEnding.orangeLost})` : 'Orange lost 0'}</p>
            </div>
        )}
    </section>;
}
