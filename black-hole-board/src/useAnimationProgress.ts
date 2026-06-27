import { useCallback, useEffect, useRef, useState } from "react";

export function easeInOutCubic(t: number): number {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Returns true when the user prefers reduced motion (animations should snap). */
export function prefersReducedMotion(): boolean {
    return (
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
}

interface RunOptions {
    durationMs: number;
    onComplete?: () => void;
}

/**
 * Drives a 0..1 progress value over `durationMs` via requestAnimationFrame.
 * Returns the raw (un-eased) progress and a `run` trigger. Honors
 * prefers-reduced-motion by completing instantly. Safe under SSR (no rAF runs).
 */
export function useAnimationProgress(): {
    progress: number;
    running: boolean;
    run: (opts: RunOptions) => void;
} {
    const [progress, setProgress] = useState(0);
    const [running, setRunning] = useState(false);
    const frame = useRef<number | null>(null);
    const startRef = useRef(0);

    const stop = useCallback(() => {
        if (frame.current !== null) {
            cancelAnimationFrame(frame.current);
            frame.current = null;
        }
    }, []);

    const run = useCallback(
        ({ durationMs, onComplete }: RunOptions) => {
            stop();
            if (typeof window === "undefined" || prefersReducedMotion() || durationMs <= 0) {
                setProgress(1);
                setRunning(false);
                onComplete?.();
                setProgress(0);
                return;
            }
            setRunning(true);
            startRef.current = performance.now();
            const tick = (now: number) => {
                const t = Math.min(1, (now - startRef.current) / durationMs);
                setProgress(t);
                if (t < 1) {
                    frame.current = requestAnimationFrame(tick);
                } else {
                    frame.current = null;
                    setRunning(false);
                    onComplete?.();
                    setProgress(0);
                }
            };
            frame.current = requestAnimationFrame(tick);
        },
        [stop],
    );

    useEffect(() => stop, [stop]);

    return { progress, running, run };
}
