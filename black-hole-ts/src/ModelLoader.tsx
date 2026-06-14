import {Board} from "./black_hole_game";
import {useEffect, useState} from "react";
import * as Sentry from "@sentry/react";
import {getModelSession, runInference, type Opponent} from "./modelService";
import {getSolverMove, getSolverReady} from "./solverService";

interface ModelLoaderProps {
    board: Board;
    setBoard: (board: Board) => void;
    /** Which players the opponent acts as. */
    players: (1 | 2)[];
    /** The AI opponent to load and run (ONNX model or WASM solver). */
    opponent: Opponent;
}

/** Stable key for effect dependencies that changes when the opponent changes. */
function opponentKey(opponent: Opponent): string {
    return opponent.kind === "model" ? `model:${opponent.model.path}` : "solver";
}

/**
 * This component manages the AI's turn by observing the board state.
 * It also displays the status of the underlying AI (ONNX model or solver).
 */
export function ModelLoader({board, setBoard, players, opponent}: ModelLoaderProps) {
    // Status can be: 'loading', 'ready', 'thinking', 'error'
    const [status, setStatus] = useState<string>("loading");
    const [error, setError] = useState<Error | null>(null);
    const [ranOnce, setRanOnce] = useState(false);

    // 1. Effect to load the opponent when it changes.
    useEffect(() => {
        let isCancelled = false;

        setStatus("loading");
        setError(null);

        const load = opponent.kind === "solver"
            ? getSolverReady()
            : getModelSession(opponent.model.path).then(() => undefined);

        load
            .then(() => {
                if (!isCancelled) setStatus("ready");
            })
            .catch(err => {
                if (!isCancelled) {
                    const errorObject = err instanceof Error ? err : new Error(String(err));
                    Sentry.captureException(errorObject);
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
                const bestMove = opponent.kind === "solver"
                    ? await getSolverMove(board)
                    : await runInference(board, opponent.model);
                if (bestMove) {
                    if (players.includes(1) && players.includes(2)) {
                        // Add a delay, so it looks like the AI is thinking.
                        const jittered = 200 + Math.random() * 400;
                        await new Promise(resolve => setTimeout(resolve, jittered));
                    }
                    setBoard(board.play(bestMove[0], bestMove[1]));
                }
                setStatus("ready");
            } catch (err) {
                const errorObject = err instanceof Error ? err : new Error(String(err));
                Sentry.captureException(errorObject);
                setError(errorObject);
                setStatus("error");
            }
        };

        makeAIMove();
    }, [board, setBoard, status, players, opponent]);

    if (error) {
        return <div>Error loading AI: {error.message}</div>;
    }

    if (status === "loading") {
        return <div>Loading AI...</div>;
    }

    if (status === "thinking") {
        return <div>AI is thinking...</div>;
    }

    return <>
        { ranOnce ? null : <div>AI Loaded Successfully!</div> }
    </>;
}
