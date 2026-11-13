import {Board} from "./black_hole_game";
import {type Dispatch, type SetStateAction, useEffect, useRef, useState} from "react";
import type {Opponent} from "./modelService";

// The original PPO model opponents (ONNX). No current opponent uses them; when
// this is off they and onnxruntime-web are left out of the build. Same test as
// the flags in features.ts, inlined so the bundler can drop the dynamic import.
const LEGACY_MODELS = import.meta.env.VITE_FEATURE_LEGACY_MODELS === 'true' ||
    (import.meta.env.VITE_FEATURE_LEGACY_MODELS !== 'false' && import.meta.env.DEV);
function legacyModels() {
    if (!LEGACY_MODELS) return Promise.reject(new Error("Model opponents are not included in this build."));
    return import("./modelService");
}
import {getBookMoveScores, getMctsMoveResult, getSolver6BookDepth, getSolverMoveResult, getSolverReady} from "./solverService";
import {getBookBackedMoveResult} from "./bookBackedOpening"; // TEMP: early-ply book bridge, remove with its call site
import {phaseBotMove} from "./phaseBot";

interface ModelLoaderProps {
    board: Board;
    setBoard: Dispatch<SetStateAction<Board>>;
    /** Which players the opponent acts as. */
    players: (1 | 2)[];
    /** The AI opponent to load and run (ONNX model or WASM solver). */
    opponent: Opponent;
    /** Slow down instant moves so a game between AIs can be followed. Defaults to true when this loader plays both sides. */
    paced?: boolean;
    solverLimits?: {
        winSeconds?: number;
        drawSeconds?: number;
        limitSeconds?: number;
    };
}

type AIMoveSource = "model" | "book" | "minmax" | "mcts" | "random" | "rules";

interface AIMoveDecision {
    move: [number, number];
    source: AIMoveSource;
    score?: number;
    limitAborted?: boolean;
    earlyCutoff?: boolean;
}

const THINKING_MESSAGE_DELAY_MS = 1000;
const THINKING_MESSAGE_INTERVAL_MS = 1800;
const THINKING_MESSAGES = [
    "Looking a few moves ahead…",
    "Checking where the black hole could form…",
    "This position needs a little more thought…",
];

/** Stable key for effect dependencies that changes when the opponent changes. */
function opponentKey(opponent: Opponent): string {
    if (opponent.kind === "model") {
        return `model:${opponent.model.path}`;
    }
    return opponent.kind;
}

function randomLegalMove(board: Board): [number, number] | null {
    const moves: [number, number][] = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            if (board.at(row, col) === 0) {
                moves.push([row, col]);
            }
        }
    }
    if (moves.length === 0) {
        return null;
    }
    return moves[Math.floor(Math.random() * moves.length)];
}

function opponentName(opponent: Opponent): string {
    if (opponent.kind === "model") {
        return opponent.model.id;
    }
    return opponent.name;
}

interface OpponentEval {
    winningCount: number;
    drawCount: number;
    bestUtil: number;
    bestUtilCount: number;
}

function compareEasyMedium(a: OpponentEval, b: OpponentEval): number {
    if (a.winningCount !== b.winningCount) {
        return b.winningCount - a.winningCount; // more winning moves is better, so b - a
    }
    if (a.winningCount > 0) {
        if (a.bestUtil !== b.bestUtil) {
            return b.bestUtil - a.bestUtil; // larger bestUtil is better for opponent, so b - a
        }
        return b.bestUtilCount - a.bestUtilCount; // larger count is better, so b - a
    }
    if (a.drawCount !== b.drawCount) {
        return b.drawCount - a.drawCount; // more draw moves is better, so b - a
    }
    if (a.drawCount > 0) {
        return b.bestUtilCount - a.bestUtilCount; // larger count is better, so b - a
    }
    if (a.bestUtil !== b.bestUtil) {
        return b.bestUtil - a.bestUtil; // larger bestUtil (less negative) is better, so b - a
    }
    return b.bestUtilCount - a.bestUtilCount; // larger count is better, so b - a
}

function compareNightmare(a: OpponentEval, b: OpponentEval): number {
    if (a.bestUtil !== b.bestUtil) {
        return a.bestUtil - b.bestUtil; // smaller bestUtil is better for Nightmare (minimizes opponent's options), so a - b
    }
    return a.bestUtilCount - b.bestUtilCount; // smaller count is better, so a - b
}

async function chooseAIMove(
    board: Board, 
    opponent: Opponent, 
    limits?: { winSeconds?: number; drawSeconds?: number; limitSeconds?: number }
): Promise<AIMoveDecision | null> {
    if (opponent.kind === "model") {
        const {runInference} = await legacyModels();
        const move = await runInference(board, opponent.model);
        return move ? { move, source: "model" } : null;
    }

    if (opponent.kind === "phase") {
        const move = phaseBotMove(board);
        return move ? { move, source: "rules" } : null;
    }

    if (opponent.kind === "solver") {
        const result = await getSolverMoveResult(board, limits);
        return result ? { move: result.move, source: result.source, score: result.score, limitAborted: result.limitAborted, earlyCutoff: result.earlyCutoff } : null;
    }

    if (opponent.kind === "mcts") {
        const result = await getMctsMoveResult(board, { sims: opponent.sims, k: opponent.k, maxMillis: opponent.maxMillis, model: opponent.model });
        return result ? { move: result.move, source: result.source, score: result.score } : null;
    }

    const isEasy = opponent.kind === "book-easy";
    const isHard = opponent.kind === "book-hard" || opponent.kind === "book-random";
    const isNightmare = opponent.kind === "book-nightmare";

    const allScores = await getBookMoveScores(board);
    if (allScores && allScores.length > 0) {
        const maximizing = board.nextMove() > 0;
        const bestScore = allScores.reduce(
            (best, ms) => maximizing ? Math.max(best, ms.score) : Math.min(best, ms.score),
            maximizing ? -Infinity : Infinity,
        );
        const bestMoves = allScores.filter(ms => ms.score === bestScore);
        const suboptimalMoves = allScores.filter(ms => ms.score !== bestScore);

        if (isEasy && Math.random() < 0.20 && suboptimalMoves.length > 0) {
            const chosen = suboptimalMoves[Math.floor(Math.random() * suboptimalMoves.length)];
            return { move: [chosen.row, chosen.col], source: "book", score: chosen.score };
        }

        if (isHard) {
            const chosen = bestMoves[Math.floor(Math.random() * bestMoves.length)];
            return { move: [chosen.row, chosen.col], source: "book", score: bestScore };
        }

        // Easy (80% path), Medium, or Nightmare
        const candidatesWithEvals: { move: { row: number; col: number; score: number }; eval: OpponentEval }[] = [];
        let hasMissingEval = false;
        for (const M of bestMoves) {
            const nextBoard = board.play(M.row, M.col);
            if (nextBoard.isGameOver()) {
                candidatesWithEvals.push({
                    move: M,
                    eval: {
                        winningCount: 0,
                        drawCount: 0,
                        bestUtil: -Infinity,
                        bestUtilCount: 0
                    }
                });
            } else {
                const oppScores = await getBookMoveScores(nextBoard);
                if (oppScores === null) {
                    hasMissingEval = true;
                    break;
                }
                const oppSign = nextBoard.nextMove();
                const utilities = oppScores.map(ms => oppSign > 0 ? ms.score : -ms.score);
                const winningMoves = utilities.filter(u => u > 0);
                const drawMoves = utilities.filter(u => u === 0);
                const bestUtil = utilities.length > 0 ? Math.max(...utilities) : -Infinity;
                const bestUtilCount = utilities.filter(u => u === bestUtil).length;
                candidatesWithEvals.push({
                    move: M,
                    eval: {
                        winningCount: winningMoves.length,
                        drawCount: drawMoves.length,
                        bestUtil,
                        bestUtilCount
                    }
                });
            }
        }

        if (hasMissingEval || candidatesWithEvals.length === 0) {
            const chosen = bestMoves[Math.floor(Math.random() * bestMoves.length)];
            return { move: [chosen.row, chosen.col], source: "book", score: bestScore };
        }

        if (isNightmare) {
            candidatesWithEvals.sort((a, b) => compareNightmare(a.eval, b.eval));
            const topEval = candidatesWithEvals[0].eval;
            const filtered = candidatesWithEvals.filter(c => compareNightmare(c.eval, topEval) === 0);
            const chosen = filtered[Math.floor(Math.random() * filtered.length)].move;
            return { move: [chosen.row, chosen.col], source: "book", score: chosen.score };
        } else {
            // Easy/Medium
            candidatesWithEvals.sort((a, b) => compareEasyMedium(a.eval, b.eval));
            const topEval = candidatesWithEvals[0].eval;
            const filtered = candidatesWithEvals.filter(c => compareEasyMedium(c.eval, topEval) === 0);
            const chosen = filtered[Math.floor(Math.random() * filtered.length)].move;
            return { move: [chosen.row, chosen.col], source: "book", score: chosen.score };
        }
    }

    const depth = await getSolver6BookDepth();
    // Use completeMaxPly, not maxPly: the top book ply can be partial, so a
    // direct miss there (handled above) must fall through to the live solver
    // rather than be treated as in-book. Beyond the fully-covered frontier the
    // solver is the only correct source.
    if (depth && board.filled > depth.completeMaxPly) {
        const result = await getSolverMoveResult(board, limits);
        if (result) {
            let move = result.move;
            if (isEasy && Math.random() < 0.20) {
                const moves: [number, number][] = [];
                for (let r = 0; r < board.rows; r++) {
                    for (let c = 0; c <= r; c++) {
                        if (board.at(r, c) === 0) {
                            moves.push([r, c]);
                        }
                    }
                }
                const suboptimalMoves = moves.filter(m => m[0] !== move[0] || m[1] !== move[1]);
                if (suboptimalMoves.length > 0) {
                    move = suboptimalMoves[Math.floor(Math.random() * suboptimalMoves.length)];
                }
            }
            return { move, source: result.source, score: result.score, limitAborted: result.limitAborted, earlyCutoff: result.earlyCutoff };
        }
        return null;
    }

    // TEMPORARY (early-ply book bridge): until the book covers plies below
    // maxPly, derive opening moves by backing book scores up a shallow minimax
    // instead of playing random. Leaves must sit on the fully-covered frontier
    // (completeMaxPly) or the bridge's all-or-nothing rule collapses against the
    // partial top ply. Remove this block and bookBackedOpening.ts once the early
    // plies land in the book (expected 2026-06-25).
    if (depth) {
        const backed = await getBookBackedMoveResult(board, depth.completeMaxPly);
        if (backed) {
            let move = backed.move;
            if (isEasy && Math.random() < 0.20) {
                const moves: [number, number][] = [];
                for (let r = 0; r < board.rows; r++) {
                    for (let c = 0; c <= r; c++) {
                        if (board.at(r, c) === 0) {
                            moves.push([r, c]);
                        }
                    }
                }
                const suboptimalMoves = moves.filter(m => m[0] !== move[0] || m[1] !== move[1]);
                if (suboptimalMoves.length > 0) {
                    move = suboptimalMoves[Math.floor(Math.random() * suboptimalMoves.length)];
                }
            }
            return { move, source: backed.source, score: backed.score };
        }
    }

    const move = randomLegalMove(board);
    return move ? { move, source: "random" } : null;
}

function logAIMove(board: Board, opponent: Opponent, decision: AIMoveDecision): void {
    console.info("AI move", {
        source: decision.source,
        opponent: opponentName(opponent),
        boardRows: board.rows,
        ply: board.filled,
        player: board.nextMove() > 0 ? 1 : 2,
        move: decision.move,
        score: decision.score,
        limitAborted: decision.limitAborted,
        earlyCutoff: decision.earlyCutoff,
    });
}

function ThinkingStatus() {
    const [messageIndex, setMessageIndex] = useState(-1);

    useEffect(() => {
        let intervalId: number | undefined;
        const timeoutId = window.setTimeout(() => {
            setMessageIndex(0);
            intervalId = window.setInterval(() => {
                setMessageIndex(index => (index + 1) % THINKING_MESSAGES.length);
            }, THINKING_MESSAGE_INTERVAL_MS);
        }, THINKING_MESSAGE_DELAY_MS);

        return () => {
            window.clearTimeout(timeoutId);
            if (intervalId !== undefined) {
                window.clearInterval(intervalId);
            }
        };
    }, []);

    const message = messageIndex < 0
        ? "AI is thinking..."
        : THINKING_MESSAGES[messageIndex];

    return <div role="status" aria-live="polite">{message}</div>;
}

/**
 * This component manages the AI's turn by observing the board state.
 * It also displays the status of the underlying AI (ONNX model or solver).
 */
export function ModelLoader({board, setBoard, players, opponent, solverLimits, paced = players.includes(1) && players.includes(2)}: ModelLoaderProps) {
    // Status can be: 'loading', 'ready', 'thinking', 'error'
    const [status, setStatus] = useState<string>("loading");
    const [error, setError] = useState<Error | null>(null);
    const [retry, setRetry] = useState(0);
    const lifecycle = useRef(0);
    useEffect(() => {
        const generation = ++lifecycle.current;
        return () => { lifecycle.current = generation + 1; };
    }, []);

    // 1. Effect to load the opponent when it changes.
    useEffect(() => {
        let isCancelled = false;

        // This effect mirrors the external opponent loader state.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setStatus("loading");
        setError(null);

        const load = opponent.kind === "model"
            ? legacyModels().then(({getModelSession}) => getModelSession(opponent.model.path)).then(() => undefined)
            : opponent.kind === "phase"
                ? Promise.resolve() // pure rules: no solver or book to fetch
                : getSolverReady(board);

        load
            .then(() => {
                if (!isCancelled) setStatus("ready");
            })
            .catch(err => {
                if (!isCancelled) {
                    const errorObject = err instanceof Error ? err : new Error(String(err));
                    setError(errorObject);
                    setStatus("error");
                }
            });

        // Cleanup function to avoid setting state if the component unmounts or opponent changes
        return () => {
            isCancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [opponentKey(opponent), board.rows, retry]);

    // 2. Effect to run inference when it's the AI's turn.
    useEffect(() => {
        const isAITurn = status === "ready" &&
            !board.isGameOver() &&
            ((board.nextMove() < 0 && players.includes(2)) ||
                (board.nextMove() > 0 && players.includes(1)));

        if (!isAITurn) {
            return;
        }

        const generation = lifecycle.current;
        const makeAIMove = async () => {
            setStatus("thinking");
            try {
                const startTime = performance.now();
                const decision = await chooseAIMove(board, opponent, solverLimits);
                const duration = performance.now() - startTime;
                if (decision) {
                    logAIMove(board, opponent, decision);
                    if (paced && duration < 200) {
                        // Add a delay, so it looks like the AI is thinking.
                        const jittered = 200 + Math.random() * 400;
                        await new Promise(resolve => setTimeout(resolve, jittered));
                    }
                    if (generation !== lifecycle.current) return;
                    setBoard((current) => current === board ? current.play(decision.move[0], decision.move[1]) : current);
                }
                if (generation === lifecycle.current) setStatus("ready");
            } catch (err) {
                if (generation !== lifecycle.current) return;
                const errorObject = err instanceof Error ? err : new Error(String(err));
                setError(errorObject);
                setStatus("error");
            }
        };

        makeAIMove();
    }, [board, setBoard, status, players, opponent, solverLimits, paced]);

    if (error) {
        return <div role="alert">The opponent couldn’t finish loading or finding a move. Your game is saved.
            <button className="text-button" onClick={() => setRetry(value => value + 1)}>Try again</button>
            <details><summary>Details</summary>{error.message}</details></div>;
    }

    if (status === "loading") {
        return <div role="status">Getting your opponent ready…</div>;
    }

    if (status === "thinking") {
        return <ThinkingStatus />;
    }

    return null;
}
