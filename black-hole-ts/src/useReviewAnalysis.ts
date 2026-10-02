import { useEffect, useState } from 'react';
import type { Board } from './black_hole_game';
import type { CoachingMove } from './coaching';
import { analyzeReview } from './reviewAnalysis';
import type { ReviewProgress } from './reviewAnalysis';
import { createReviewSolver, getSolver6BookDepth } from './solverService';

// Only verified move scores survive leaving the screen; workers do not.
const cache = new Map<string, CoachingMove[]>();

export function useReviewAnalysis(positions: readonly Board[], paused: boolean, retry: number) {
    const [result, setResult] = useState<{ positions: readonly Board[]; progress: ReviewProgress } | null>(null);
    useEffect(() => {
        if (paused) return;
        const controller = new AbortController();
        const solver = createReviewSolver();
        let latest: ReviewProgress | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const flush = () => {
            timer = undefined;
            if (!controller.signal.aborted && latest) setResult({ positions, progress: latest });
        };
        const run = async () => {
            const depth = positions[0].rows === 6 ? await getSolver6BookDepth() : null;
            if (controller.signal.aborted) return;
            await analyzeReview(positions, { depth, book: solver.book, evaluate: solver.evaluate, cache }, {
                signal: controller.signal,
                onUpdate(progress) {
                    latest = progress;
                    if (progress.phase === 'complete') {
                        clearTimeout(timer);
                        flush();
                    } else if (timer === undefined) timer = setTimeout(flush, 100);
                },
            });
        };
        // Per-position failures are reported as unavailable by the analyzer.
        // Cancellation settles requests before this promise is discarded.
        void run().catch(error => {
            if (!controller.signal.aborted) console.error('Review analysis failed:', error);
        }).finally(() => solver.dispose());
        return () => {
            controller.abort();
            clearTimeout(timer);
            solver.dispose(); // Interrupt even a synchronous WASM search.
        };
    }, [positions, paused, retry]);
    return result?.positions === positions ? result.progress : null;
}
