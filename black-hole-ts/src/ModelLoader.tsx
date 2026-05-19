import {Board} from "./black_hole_game";
import {useEffect, useState} from "react";
import * as Sentry from "@sentry/react";
import {getModelSession, runInference, type ModelDetails} from "./modelService";

interface ModelLoaderProps {
    board: Board;
    setBoard: (board: Board) => void;
    /** Which players the model acts as. */
    players: (1 | 2)[];
    /** The details of the model to load and run. */
    model: ModelDetails;
}

/**
 * This component manages the AI's turn by observing the board state.
 * It also displays the status of the underlying ML model.
 */
export function ModelLoader({board, setBoard, players, model}: ModelLoaderProps) {
    // Status can be: 'loading', 'ready', 'thinking', 'error'
    const [status, setStatus] = useState<string>("loading");
    const [error, setError] = useState<Error | null>(null);
    const [ranInferenceOnce, setRanInferenceOnce] = useState(false);

    // 1. Effect to load the model session when the model changes.
    useEffect(() => {
        let isCancelled = false;
        
        setStatus("loading");
        setError(null);

        getModelSession(model.path)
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

        // Cleanup function to avoid setting state if the component unmounts or model changes
        return () => {
            isCancelled = true;
        };
    }, [model]); 

    // 2. Effect to run inference when it's the AI's turn.
    useEffect(() => {
        // Assuming the AI is player -1. The model should only act when it's its turn.
        const isAITurn = status === "ready" &&
            !board.isGameOver() &&
            ((board.nextMove() < 0 && players.includes(2)) ||
                (board.nextMove() > 0 && players.includes(1)));

        if (!isAITurn) {
            return;
        }

        const makeAIMove = async () => {
            setStatus("thinking");
            setRanInferenceOnce(true);
            try {
                const bestMove = await runInference(board, model);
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
    }, [board, setBoard, status, players, model]);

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
        { ranInferenceOnce ? null : <div>AI Loaded Successfully!</div> }
    </>;
}