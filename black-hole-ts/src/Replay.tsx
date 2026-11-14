import { useMemo, useState } from 'react';
import { Board } from './black_hole_game';
import BoardView from './BoardView';
import { describeOutcome } from './coaching';
import type { CoachingPlayer } from './coaching';
import { COACH } from './features';
import { mistakeKind, mistakeLabel, reviewTimeline } from './reviewAnalysis';
import { useReviewAnalysis } from './useReviewAnalysis';
import ReviewDecision from './ReviewDecision';
import { shareBoard } from './shareLinks';
import './Replay.css';

const BOTH_PLAYERS: readonly CoachingPlayer[] = [1, 2];
interface ReplayProps {
    board: Board;
    players?: readonly CoachingPlayer[];
    onBack: () => void;
    onPlay?: () => void;
    /** Start a game from the position on screen (the slider's move). */
    onPlayFrom?: (position: Board) => void;
}

export default function Replay({ board: finalBoard, players = BOTH_PLAYERS, onBack, onPlay, onPlayFrom }: ReplayProps) {
    const positions = useMemo(() => reviewTimeline(finalBoard), [finalBoard]);
    const [step, setStep] = useState(finalBoard.filled);
    const [practice, setPractice] = useState<'try' | 'show' | null>(null);
    const [example, setExample] = useState(false);
    const [both, setBoth] = useState(players.length !== 1);
    const [retry, setRetry] = useState(0);
    const [shareMessage, setShareMessage] = useState('');
    const progress = useReviewAnalysis(positions, example, retry);
    const board = positions[step];
    const scores = board.scores();
    const result = scores.player1 === scores.player2 ? 'A draw' : `${scores.player1 > scores.player2 ? 'Blue' : 'Orange'} wins by ${Math.abs(scores.player1 - scores.player2)}`;
    const inScope = (moveNumber: number) => both || players.includes(moveNumber % 2 === 1 ? 1 : 2);
    const decisions = progress?.decisions.filter(decision => inScope(decision.moveNumber)) ?? [];
    const checked = decisions.filter(decision => decision.state === 'complete').length;
    const unavailable = decisions.filter(decision => decision.state === 'unavailable').length;
    const total = both ? finalBoard.filled : positions.slice(1).filter(position => inScope(position.filled)).length;
    const mistakes = decisions.flatMap(decision => decision.moment && mistakeKind(decision.moment) ? [decision.moment] : []);
    const previous = [...mistakes].reverse().find(moment => moment.moveNumber < step);
    const next = mistakes.find(moment => moment.moveNumber > step);
    const selected = progress?.decisions[step - 1];
    const moment = selected?.moment;
    const navigate = (moveNumber: number) => {
        setPractice(null);
        setExample(false);
        setStep(moveNumber);
    };
    const handleShare = async () => {
        try {
            const status = await shareBoard('replay', finalBoard);
            setShareMessage(status === 'copied' ? 'Review link copied.' : 'Review shared.');
        } catch (error) {
            setShareMessage(error instanceof Error ? error.message : 'Could not share this game.');
        }
    };
    return (
        <section className="replay-screen" aria-label="Game review">
            <button className="replay-back" onClick={onBack}>← Back</button>
            <p className="replay-eyebrow">Replay · Compare · Practice</p>
            <h1>Review game</h1>
            <p className="replay-status" aria-live="polite">{board.isGameOver() ? result : step === 0 ? 'Every game begins with an empty board.' : `Move ${step}: ${step % 2 === 1 ? 'Blue' : 'Orange'} placed ${Math.ceil(step / 2)}.`}</p>
            <div className="replay-controls" aria-label="Replay controls">
                <button onClick={() => navigate(0)} disabled={step === 0} aria-label="First position">↤</button>
                <button onClick={() => navigate(step - 1)} disabled={step === 0}>Previous</button>
                <span>{step} / {finalBoard.filled}</span>
                <button onClick={() => navigate(step + 1)} disabled={step === finalBoard.filled}>Next</button>
                <button onClick={() => navigate(finalBoard.filled)} disabled={step === finalBoard.filled} aria-label="Last position">↦</button>
            </div>
            <div className="review-timeline">
                <label htmlFor="review-move">Move</label>
                <input id="review-move" aria-label="Replay move" type="range" min="0" max={finalBoard.filled} value={step} onChange={event => navigate(Number(event.target.value))}/>
                <div className="review-markers" role="group" aria-label="Suboptimal moves">
                    {mistakes.map(moment => <button key={moment.moveNumber} className={`review-marker ${mistakeKind(moment) === 'margin' ? 'margin' : 'outcome'}`}
                        style={{ left: `${moment.moveNumber / finalBoard.filled * 100}%` }}
                        title={`Move ${moment.moveNumber}: ${mistakeLabel(moment)}`}
                        aria-label={`Move ${moment.moveNumber}, ${moment.player === 1 ? 'Blue' : 'Orange'}: ${mistakeLabel(moment)}`}
                        aria-pressed={step === moment.moveNumber} onClick={() => navigate(moment.moveNumber)}>
                        <span aria-hidden="true">{mistakeKind(moment) === 'margin' ? '●' : '◆'}</span>
                    </button>)}
                </div>
            </div>
            <p className="review-legend">◆ Lost a win or draw · ● Smaller final margin</p>
            <div className="replay-actions">
                <button disabled={!previous} onClick={() => previous && navigate(previous.moveNumber)}>Previous mistake</button>
                <button disabled={!next} onClick={() => next && navigate(next.moveNumber)}>Next mistake</button>
                {players.length === 1 && <label className="review-scope"><input type="checkbox" checked={both} onChange={event => {setBoth(event.target.checked); setPractice(null); setExample(false);}}/> Both players</label>}
            </div>
            <p className="review-progress" role="status">
                {example ? 'Analysis paused while you explore the example ending.' : progress?.phase === 'complete' ? 'Analysis finished.'
                    : progress?.phase === 'live' ? `Checking move ${progress.decisions.find(decision => decision.state === 'running')?.moveNumber ?? '…'}, working backward from the ending. You can keep replaying.`
                        : 'Checking opening-book positions first. You can keep replaying.'}
                {' '}{checked} / {total} {both ? 'moves' : 'your moves'} checked.
                {unavailable > 0 && ` ${unavailable} couldn’t be verified.`}
                {checked > 0 && mistakes.length === 0 && ' No mistakes found in the checked moves.'}
            </p>
            {practice && moment ? <div className="review-practice"><ReviewDecision key={step}
                review={{kind: moment.loss > 0 ? 'improvement' : 'best-play', moment}} multiplePlayers={both || !players.includes(moment.player)} initialAction={practice}
                onExit={() => {setPractice(null); setExample(false);}} onExampleChange={setExample}/></div>
                : <>
                    <BoardView board={board} onCellClick={() => {}} canPlay={false}/>
                    {board.isGameOver() && <p>Safe points: <span className="replay-blue">Blue {scores.player1}</span> · <span className="replay-orange">Orange {scores.player2}</span></p>}
                    {step > 0 && <div className="coaching-panel review-decision" aria-label={`Analysis of move ${step}`}>
                        {moment ? <>
                            <div className="coaching-badge-row">
                                <h2>Move {step}: {mistakeLabel(moment)}</h2>
                                {COACH && moment.diagnosis && moment.loss > 0 && (
                                    <>
                                        <span className="badge-experimental">EXPERIMENTAL COACH</span>
                                        <span className="badge-theme">{moment.diagnosis.theme}</span>
                                    </>
                                )}
                            </div>
                            {COACH && moment.diagnosis && moment.loss > 0 && (
                                <p className="coaching-why-summary"><strong>Why:</strong> {moment.diagnosis.weaknessSummary}</p>
                            )}
                            <p>{moment.player === 1 ? 'Blue' : 'Orange'}: {describeOutcome(moment.played.score, moment.player)} after the recorded move, with perfect play from here.</p>
                            {moment.loss > 0 && <p>A best move would {describeOutcome(moment.best.score, moment.player)}.</p>}
                            <div className="coaching-actions"><button className="primary" onClick={() => setPractice('try')}>{moment.loss > 0 ? 'Try another move' : 'Try this position'}</button><button className="secondary" onClick={() => setPractice('show')}>Show best move</button></div>
                        </> : selected?.state === 'unavailable' ? <><h2>Analysis unavailable</h2><p>This position couldn’t be verified. You can still replay the recorded moves.</p>
                            <button className="secondary" onClick={() => setRetry(value => value + 1)}>Retry analysis</button></>
                            : <><h2>{selected?.state === 'running' ? 'Analyzing this move…' : 'Analysis pending'}</h2><p>Practice and comparison will appear when every legal move has been checked.</p></>}
                    </div>}
                </>}
            <div className="replay-actions">{onPlayFrom && !board.isGameOver() && <button className="primary" onClick={() => onPlayFrom(board)}>Play from move {step + 1}</button>}<button onClick={handleShare}>Share game</button>{onPlay && <button onClick={onPlay}>{finalBoard.isGameOver() ? 'Play again' : 'Continue playing'}</button>}</div>
            <p role="status" className="replay-share-status">{shareMessage}</p>
        </section>
    );
}
