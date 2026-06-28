import {Board} from "./black_hole_game";
import {type Dispatch, type SetStateAction, useEffect, useState} from "react";
import {getModelSession, runInference, type Opponent} from "./modelService";
import {getBookMoveResult, getSolver6BookDepth, getSolverMoveResult, getSolverReady} from "./solverService";
import {getBookBackedMoveResult} from "./bookBackedOpening"; // TEMP: early-ply book bridge, remove with its call site

interface ModelLoaderProps {
    board: Board;
    setBoard: Dispatch<SetStateAction<Board>>;
    /** Which players the opponent acts as. */
    players: (1 | 2)[];
    /** The AI opponent to load and run (ONNX model or WASM solver). */
    opponent: Opponent;
    solverLimits?: {
        winSeconds?: number;
        drawSeconds?: number;
        limitSeconds?: number;
    };
}

type AIMoveSource = "model" | "book" | "minmax" | "random";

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
    "Reading the board very intensely...",
    "Trying not to overthink a triangular board...",
    "Checking if confidence can be negotiated...",
    "Still thinking... the neurons asked for a whiteboard.",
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

async function chooseAIMove(
    board: Board, 
    opponent: Opponent, 
    limits?: { winSeconds?: number; drawSeconds?: number; limitSeconds?: number }
): Promise<AIMoveDecision | null> {
    if (opponent.kind === "model") {
        const move = await runInference(board, opponent.model);
        return move ? { move, source: "model" } : null;
    }

    if (opponent.kind === "solver") {
        const result = await getSolverMoveResult(board, limits);
        return result ? { move: result.move, source: result.source, score: result.score, limitAborted: result.limitAborted, earlyCutoff: result.earlyCutoff } : null;
    }

    const bookResult = await getBookMoveResult(board);
    if (bookResult) {
        return { move: bookResult.move, source: "book", score: bookResult.score };
    }

    const depth = await getSolver6BookDepth();
    // Use completeMaxPly, not maxPly: the top book ply can be partial, so a
    // direct miss there (handled above) must fall through to the live solver
    // rather than be treated as in-book. Beyond the fully-covered frontier the
    // solver is the only correct source.
    if (depth && board.filled > depth.completeMaxPly) {
        const result = await getSolverMoveResult(board, limits);
        return result ? { move: result.move, source: result.source, score: result.score, limitAborted: result.limitAborted, earlyCutoff: result.earlyCutoff } : null;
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
            return { move: backed.move, source: backed.source, score: backed.score };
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
export function ModelLoader({board, setBoard, players, opponent, solverLimits}: ModelLoaderProps) {
    // Status can be: 'loading', 'ready', 'thinking', 'error'
    const [status, setStatus] = useState<string>("loading");
    const [error, setError] = useState<Error | null>(null);
    const [ranOnce, setRanOnce] = useState(false);

    // 1. Effect to load the opponent when it changes.
    useEffect(() => {
        let isCancelled = false;

        // This effect mirrors the external opponent loader state.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setStatus("loading");
        setError(null);

        const load = opponent.kind === "model"
            ? getModelSession(opponent.model.path).then(() => undefined)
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
    }, [opponentKey(opponent)]);

    // 2. Effect to run inference when it's the AI's turn.
    useEffect(() => {
        const isAITurn = status === "ready" &&
            !board.isGameOver() &&
            ((board.nextMove() < 0 && players.includes(2)) ||
                (board.nextMove() > 0 && players.includes(1)));

        if (!isAITurn) {
            return;
        }

        const makeAIMove = async () => {
            setStatus("thinking");
            setRanOnce(true);
            try {
                const startTime = performance.now();
                const decision = await chooseAIMove(board, opponent, solverLimits);
                const duration = performance.now() - startTime;
                if (decision) {
                    logAIMove(board, opponent, decision);
                    if (players.includes(1) && players.includes(2) && duration < 200) {
                        // Add a delay, so it looks like the AI is thinking.
                        const jittered = 200 + Math.random() * 400;
                        await new Promise(resolve => setTimeout(resolve, jittered));
                    }
                    setBoard((current) => current === board ? current.play(decision.move[0], decision.move[1]) : current);
                }
                setStatus("ready");
            } catch (err) {
                const errorObject = err instanceof Error ? err : new Error(String(err));
                setError(errorObject);
                setStatus("error");
            }
        };

        makeAIMove();
    }, [board, setBoard, status, players, opponent, solverLimits]);

    if (error) {
        return <div>Error loading AI: {error.message}</div>;
    }

    if (status === "loading") {
        return <div>Loading AI...</div>;
    }

    if (status === "thinking") {
        return <ThinkingStatus />;
    }

    return <>
        { ranOnce ? null : <div>AI Loaded Successfully!</div> }
    </>;
}
