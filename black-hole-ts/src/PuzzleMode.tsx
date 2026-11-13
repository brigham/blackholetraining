import { useEffect, useRef, useState } from 'react';
import BoardView from './BoardView';
import { Board } from './black_hole_game';
import { getSolverMoveScores } from './solverService';
import { bestPuzzleMove, generatePuzzle, PUZZLE_LEVELS, puzzleStars } from './puzzles';
import type { Puzzle, PuzzleMove } from './puzzles';
import type { Hint } from './useSolverHints';
import './PuzzleMode.css';
import { shareBoard } from './shareLinks';
import HintPanel from './HintPanel';
import {FIRST_HINT_STAGE} from './progressiveHints';
import { verifiedBestCell } from './progressiveHints';
import type { HintStage } from './progressiveHints';

const PROGRESS_KEY = 'blackhole-puzzles-v1';
const STARS_KEY = 'blackhole-puzzle-stars-v1';

function loadStars(): number[] {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(STARS_KEY) ?? '[]');
        return PUZZLE_LEVELS.map((_, i) => Array.isArray(saved) && Number.isInteger(saved[i]) &&
            saved[i] >= 0 && saved[i] <= 3 ? saved[i] : 0);
    } catch {
        return PUZZLE_LEVELS.map(() => 0);
    }
}

function Stars({ count }: { count: number }) {
    return <span className="puzzle-stars" role="img" aria-label={`${count} of 3 stars`}>
        <span aria-hidden="true">{'★'.repeat(count)}{'☆'.repeat(3 - count)}</span>
    </span>;
}

function loadSolved(): number[] {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? '[]');
        return Array.isArray(saved)
            ? [...new Set(saved.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < PUZZLE_LEVELS.length))]
            : [];
    } catch {
        return [];
    }
}

export default function PuzzleMode({ onExit, sharedBoard }: { onExit: () => void; sharedBoard?: Board }) {
    const [sharedActive, setSharedActive] = useState(!!sharedBoard);
    const [shareStatus, setShareStatus] = useState('');
    const [solved, setSolved] = useState(loadSolved);
    const [stars, setStars] = useState(loadStars);
    const [level, setLevel] = useState(() => {
        const first = PUZZLE_LEVELS.findIndex((_, i) => !solved.includes(i));
        return first < 0 ? 0 : first;
    });
    const [variant, setVariant] = useState(0);
    const [generationRetry, setGenerationRetry] = useState(0);
    const requestKey = `${sharedActive ? 'shared' : level}-${variant}-${generationRetry}`;
    const [result, setResult] = useState<{ key: string; puzzle?: Puzzle; error?: string } | null>(null);

    useEffect(() => {
        try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(solved)); } catch { /* Storage is optional. */ }
    }, [solved]);

    useEffect(() => {
        try { localStorage.setItem(STARS_KEY, JSON.stringify(stars)); } catch { /* Storage is optional. */ }
    }, [stars]);

    useEffect(() => {
        const controller = new AbortController();
        const generate = async (): Promise<Puzzle> => {
            if (!sharedActive || !sharedBoard) return generatePuzzle(level, variant, getSolverMoveScores, controller.signal);
            const remaining = sharedBoard.cellCount - sharedBoard.filled - 1;
            if (sharedBoard.rows !== 6 || remaining < 1 || remaining > 6) throw new Error('Shared puzzles need 1–6 placements remaining on the standard board.');
            const moves = await getSolverMoveScores(sharedBoard);
            const sign = sharedBoard.nextMove() > 0 ? 1 : -1;
            return { board: sharedBoard, human: sign === 1 ? 1 : 2,
                winningChoices: moves.filter(move => move.score * sign > 0).length,
                bestMargin: bestPuzzleMove(sharedBoard, moves).score * sign };
        };
        generate().then(puzzle => {
            if (!controller.signal.aborted) setResult({ key: requestKey, puzzle });
        }).catch(error => {
            if (!controller.signal.aborted) setResult({ key: requestKey, error: String(error.message ?? error) });
        });
        return () => controller.abort();
    }, [level, variant, requestKey, sharedActive, sharedBoard]);

    const current = result?.key === requestKey ? result : null;
    return <section className="puzzle-mode" aria-label="Black Hole puzzles">
        <div className="puzzle-heading">
            <div><h2>{sharedActive ? "A challenge for you" : "Endgame puzzles"}</h2><p>One empty space. Make it count.</p></div>
            <span>{solved.length} / {PUZZLE_LEVELS.length} solved
                <small className="puzzle-star-total">{stars.reduce((sum, count) => sum + count, 0)} / {PUZZLE_LEVELS.length * 3} stars</small>
            </span>
        </div>
        <nav className="puzzle-levels" aria-label="Puzzle levels">
            {PUZZLE_LEVELS.map((_, i) => <button key={i}
                className={!sharedActive && level === i ? 'selected' : ''}
                aria-current={!sharedActive && level === i ? 'step' : undefined}
                aria-label={`Puzzle ${i + 1}${solved.includes(i) ? ', solved' : ''}${stars[i] ? `, ${stars[i]} stars` : ''}`}
                onClick={() => { setSharedActive(false); setShareStatus(''); setLevel(i); setVariant(0); }}>
                <span>{i + 1}{solved.includes(i) && !stars[i] ? ' ✓' : ''}</span>
                <Stars count={stars[i]} />
            </button>)}
        </nav>
        <p className="puzzle-caption">{sharedActive ? "Shared position" : `Puzzle ${level + 1}`} · {sharedActive && sharedBoard ? sharedBoard.cellCount - sharedBoard.filled - 1 : PUZZLE_LEVELS[level].remaining} placements left, including the opponent’s</p>
        {current?.puzzle ? <PuzzleSession key={requestKey} puzzle={current.puzzle}
            onSolved={earned => {
                if (sharedActive) return;
                setSolved(previous => previous.includes(level) ? previous : [...previous, level]);
                setStars(previous => earned > previous[level]
                    ? previous.map((count, i) => i === level ? earned : count) : previous);
            }}
            onNext={() => {
                setSharedActive(false); setShareStatus('');
                if (level < PUZZLE_LEVELS.length - 1) { setLevel(level + 1); setVariant(0); }
                else setVariant(variant + 1);
            }}
            nextLabel={level === PUZZLE_LEVELS.length - 1 ? 'Another challenge' : 'Next puzzle'}
        /> : <div className="puzzle-loading" role={current?.error ? 'alert' : 'status'}>
            {current?.error ? <><p>Couldn’t prepare this position. {current.error}</p><button className="primary" onClick={() => setGenerationRetry(previous => previous + 1)}>Try again</button></> : 'Finding your endgame…'}
        </div>}
        <div className="puzzle-actions">
            <button className="puzzle-secondary" onClick={() => { setSharedActive(false); setShareStatus(''); setVariant(variant + 1); }}>Another position</button>
            {current?.puzzle && <button className="puzzle-secondary" onClick={async () => {
                try { setShareStatus(await shareBoard('puzzle', current.puzzle!.board) === 'copied' ? 'Challenge link copied!' : 'Challenge shared!'); }
                catch (error) { setShareStatus(error instanceof Error ? error.message : 'Could not share this challenge.'); }
            }}>Share challenge</button>}
            <button className="puzzle-secondary" onClick={onExit}>Back to start</button>
        </div>
        <p className="puzzle-caption" role="status">{shareStatus}</p>
        <p className="puzzle-caption">Leave one empty space: the black hole. Adjacent pieces are lost; most points left wins.
            The opponent always plays its best move.</p>
    </section>;
}

function PuzzleSession({ puzzle, onSolved, onNext, nextLabel }: {
    puzzle: Puzzle; onSolved: (stars: number) => void; onNext: () => void; nextLabel: string;
}) {
    const [history, setHistory] = useState<Board[]>([puzzle.board]);
    const board = history[history.length - 1];
    const [analysis, setAnalysis] = useState<{ board: Board; moves?: PuzzleMove[]; error?: string } | null>(null);
    const [hintRequest, setHintRequest] = useState<{board: Board; stage: HintStage} | null>(null);
    const hintStage = hintRequest?.board === board ? hintRequest.stage : 0;
    const setHintStage = (stage: HintStage) => { setHintRequest({board, stage}); if (stage > 0) setAssisted(true); };
    const [assisted, setAssisted] = useState(false);
    const [retry, setRetry] = useState(0);
    const reportedStars = useRef(0);
    const humanSign = puzzle.human === 1 ? 1 : -1;
    const humanTurn = (board.nextMove() > 0 ? 1 : 2) === puzzle.human;
    const over = board.isGameOver();
    const scores = board.scores();
    const margin = (scores.player1 - scores.player2) * humanSign;
    const won = over && margin > 0;
    const achievedBest = over && margin === puzzle.bestMargin;
    const earnedStars = over ? puzzleStars(margin, puzzle.bestMargin) : 0;
    const current = analysis?.board === board ? analysis : null;
    const moves = current?.moves;

    useEffect(() => {
        if (over) return;
        let cancelled = false;
        const timer = { id: undefined as ReturnType<typeof setTimeout> | undefined };
        getSolverMoveScores(board).then(moves => {
            if (cancelled) return;
            // Treat an invalid solver response as an error, never a random move.
            const best = bestPuzzleMove(board, moves);
            setAnalysis({ board, moves });
            if (!humanTurn) {
                timer.id = setTimeout(() => {
                    if (!cancelled) setHistory(previous => previous[previous.length - 1] === board
                        ? [...previous, board.play(best.row, best.col)] : previous);
                }, 450);
            }
        }).catch(error => {
            if (!cancelled) setAnalysis({ board, error: String(error.message ?? error) });
        });
        return () => { cancelled = true; clearTimeout(timer.id); };
    }, [board, humanTurn, over, retry]);

    useEffect(() => {
        if (earnedStars > reportedStars.current) {
            reportedStars.current = earnedStars;
            onSolved(earnedStars);
        }
    }, [earnedStars, onSolved]);

    const hints = new Map<string, Hint>();
    if (humanTurn && moves) {
        for (const move of moves) {
            const value = move.score * humanSign;
            hints.set(`${move.row}-${move.col}`, { value, result: value > 0 ? 'W' : value < 0 ? 'L' : 'D' });
        }
    }

    function undo() {
        let index = history.length - 2;
        while (index > 0 && (history[index].nextMove() > 0 ? 1 : 2) !== puzzle.human) index--;
        setHistory(history.slice(0, Math.max(0, index) + 1));
        setHintRequest(null);
    }

    const color = puzzle.human === 1 ? 'Blue' : 'Orange';
    return <>
        <div className="puzzle-objective">
            <span className={`puzzle-player puzzle-player-${puzzle.human}`}>You are {color}</span>
            <h3>{puzzle.bestMargin > 0 ? 'Win from here' : puzzle.bestMargin === 0 ? 'Find the draw' : 'Keep as many points as you can'}</h3>
            <p>{puzzle.bestMargin > 0 ? `Win by ${puzzle.bestMargin} ${puzzle.bestMargin === 1 ? 'point' : 'points'} for all three stars.`
                : puzzle.bestMargin === 0 ? 'A draw is the best result against perfect play.' : `Against perfect play, the best result is a loss by ${-puzzle.bestMargin}.`}</p>
            {puzzle.bestMargin > 1 && <p className="puzzle-caption">Two stars: win by {Math.ceil(puzzle.bestMargin / 2)}+.
                {puzzle.bestMargin > 2 ? ' One star: any smaller win.' : ''}</p>}
        </div>
        <div className={`puzzle-status${won ? ' puzzle-success' : ''}`} role="status" aria-live="polite">
            {over ? <>
                <strong>{won ? 'Puzzle solved!' : achievedBest ? margin === 0 ? 'You found the draw!' : 'You found the best result.' : margin === 0 ? 'A draw — try another move for the win.' : 'The opponent wins this time.'}</strong>
                {won && <Stars count={earnedStars} />}
                <p>You kept {puzzle.human === 1 ? scores.player1 : scores.player2} points;
                    the opponent kept {puzzle.human === 1 ? scores.player2 : scores.player1}.
                    {won ? assisted ? ' Solved with help.' : ' Nicely played.' : achievedBest ? ' That is the best possible result against perfect play.' : ' Undo a move or retry the position.'}</p>
                {won && <p>{earnedStars === 3 ? `Best possible margin: +${margin}.` :
                    `You won by ${margin}; the best possible margin is ${puzzle.bestMargin}. Retry for three stars.`}</p>}
            </> : current?.error ? <span role="alert">Couldn’t analyze this position. {current.error}</span>
                : !humanTurn ? 'Opponent is thinking…'
                    : !moves ? 'Preparing your turn…'
                        : `Your turn · place ${Math.abs(board.nextMove())} · ${board.cellCount - board.filled - 1} placements left`}
        </div>
        <BoardView board={board} canPlay={!over && humanTurn && !!moves}
            hints={hintStage === 3 ? hints : undefined} numericOverlay={hintStage === 3 ? 'margins' : 'off'}
            suggestedCell={hintStage === 2 ? verifiedBestCell(board, hints, !moves) : undefined} onCellClick={(row, col) => {
                if (over || !humanTurn || !moves || board.at(row, col) !== 0) return;
                setHintRequest(null);
                setHistory(previous => previous[previous.length - 1] === board
                    ? [...previous, board.play(row, col)] : previous);
            }}/>
        <HintPanel board={board} stage={hintStage} onStage={setHintStage} pending={!moves && !current?.error} bestCell={verifiedBestCell(board, hints, !moves)} available={humanTurn} error={current?.error}/>
        <div className="puzzle-actions">
            {(won || achievedBest) && <button onClick={onNext}>{nextLabel}</button>}
            <button className="puzzle-secondary" disabled={history.length === 1} onClick={() => {
                setAssisted(true); undo();
            }}>Undo</button>
            <button className="puzzle-secondary" onClick={() => {
                setHistory([puzzle.board]); setHintRequest(null); setAssisted(false); setAnalysis(null); setRetry(value => value + 1);
            }}>Retry puzzle</button>
            {!over && <button className="puzzle-secondary" disabled={!humanTurn} aria-pressed={hintStage > 0} onClick={() => setHintStage(hintStage ? 0 : FIRST_HINT_STAGE)}>{hintStage ? 'Hide hint' : 'Hint'}</button>}
            {current?.error && <button onClick={() => { setAnalysis(null); setRetry(retry + 1); }}>Retry analysis</button>}
        </div>
    </>;
}
