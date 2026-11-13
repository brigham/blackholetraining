import React, {
    forwardRef,
    useCallback,
    useEffect,
    useImperativeHandle,
    useMemo,
    useState,
} from "react";
import { Board } from "./black_hole_game";
import { resolveLayout, type LayoutOptions } from "./geometry";
import { computeCells } from "./cells";
import { boardRootClass, renderCells, type BoardStyleProps, type BoardTheme } from "./IllustrationBoard";
import { BoardBackdrop } from "./boardChrome";
import { easeInOutCubic, useAnimationProgress } from "./useAnimationProgress";

export interface ScoringBoardHandle {
    /**
     * Plays a move, then animates every piece that becomes locked-in as a result
     * (the played piece if it is immediately surrounded, plus any neighbor whose
     * last empty cell this move just filled) flying into its owner's total.
     * Resolves when the banking settles. A no-op on filled cells / game over.
     */
    playMove: (row: number, col: number) => Promise<void>;
    /** Restore the starting position (its already-safe pieces stay pre-banked). */
    reset: () => void;
}

export interface ScoringBoardProps extends LayoutOptions, BoardStyleProps {
    /** Starting position. Pieces already locked-in here start pre-banked. */
    board: Board;
    theme?: BoardTheme;
    /** Let the viewer click an empty cell to play a move. Default true. */
    interactive?: boolean;
    /** Per-token flight duration in ms. Default 650. */
    flightDurationMs?: number;
    /** Delay between successive tokens in ms. Default 120. */
    staggerMs?: number;
    /** Height (user units) reserved below the board for the totals. Default 64. */
    scoreAreaHeight?: number;
    /** Labels for the two running totals. Default ["P1", "P2"]. */
    totalLabels?: [string, string];
    ariaLabel?: string;
    className?: string;
    style?: React.CSSProperties;
    onSettle?: (totals: { player1: number; player2: number }) => void;
}

interface FlyToken {
    key: string;
    value: number; // signed
    owner: 1 | 2;
    from: { x: number; y: number };
}

/** Keys of every locked-in (safe) piece on a board. */
function safeKeys(board: Board): string[] {
    const keys: string[] = [];
    for (let r = 0; r < board.rows; r++) {
        for (let c = 0; c <= r; c++) {
            if (board.isSafe(r, c)) keys.push(`${r}-${c}`);
        }
    }
    return keys;
}

/**
 * Illustrates the locked-in scoring rule: a piece scores for its owner once it
 * is surrounded. Pieces already locked-in at the start are shown banked; playing
 * a move animates the pieces that become locked-in as a consequence, flying their
 * value into the running total (which ticks up as tokens land).
 */
export const ScoringBoard = forwardRef<ScoringBoardHandle, ScoringBoardProps>(
    function ScoringBoard(
        {
            board,
            theme = "classic",
            blackHoleStyle,
            swallowedStyle,
            interactive = true,
            flightDurationMs = 650,
            staggerMs = 120,
            scoreAreaHeight = 64,
            totalLabels = ["P1", "P2"],
            ariaLabel,
            className,
            style,
            pitch,
            radius,
            padding,
            onSettle,
        },
        ref,
    ) {
        const layout = useMemo(
            () => resolveLayout(board.rows, { pitch, radius, padding }),
            [board.rows, pitch, radius, padding],
        );

        const [display, setDisplay] = useState(board);
        // Pieces already locked-in at the start are banked without animation.
        const [banked, setBanked] = useState<Set<string>>(() => new Set(safeKeys(board)));
        const [flight, setFlight] = useState<{ tokens: FlyToken[]; totalMs: number } | null>(null);
        const { progress, run } = useAnimationProgress();

        // Re-initialize when the starting position changes.
        useEffect(() => {
            setDisplay(board);
            setBanked(new Set(safeKeys(board)));
            setFlight(null);
        }, [board]);

        const scoreY = layout.height + scoreAreaHeight * 0.55;
        const p1Target = { x: layout.padding + layout.radius, y: scoreY };
        const p2Target = { x: layout.width - layout.padding - layout.radius, y: scoreY };

        const playMove = useCallback(
            (row: number, col: number): Promise<void> => {
                if (display.isGameOver() || display.at(row, col) !== 0) {
                    return Promise.resolve();
                }
                const next = display.play(row, col);
                setDisplay(next);

                // Pieces that are locked-in now but weren't banked yet.
                const tokens: FlyToken[] = [];
                for (const key of safeKeys(next)) {
                    if (banked.has(key)) continue;
                    const [r, c] = key.split("-").map(Number);
                    const v = next.at(r, c);
                    tokens.push({ key, value: v, owner: v > 0 ? 1 : 2, from: layout.cell(r, c) });
                }
                if (tokens.length === 0) return Promise.resolve();

                const totalMs = flightDurationMs + (tokens.length - 1) * staggerMs;
                return new Promise((resolve) => {
                    setFlight({ tokens, totalMs });
                    run({
                        durationMs: totalMs,
                        onComplete: () => {
                            setBanked((prev) => {
                                const n = new Set(prev);
                                for (const t of tokens) n.add(t.key);
                                return n;
                            });
                            setFlight(null);
                            resolve();
                        },
                    });
                });
            },
            [display, banked, layout, flightDurationMs, staggerMs, run],
        );

        useImperativeHandle(
            ref,
            () => ({
                playMove,
                reset: () => {
                    setDisplay(board);
                    setBanked(new Set(safeKeys(board)));
                    setFlight(null);
                },
            }),
            [playMove, board],
        );

        // Local 0..1 progress of token i, accounting for its stagger offset.
        const tokenProgress = (i: number): number => {
            if (!flight) return 0;
            const elapsed = progress * flight.totalMs;
            return Math.max(0, Math.min(1, (elapsed - i * staggerMs) / flightDurationMs));
        };

        const flyingKeys = useMemo(() => new Set((flight?.tokens ?? []).map((t) => t.key)), [flight]);
        const bankedOrFlying = useMemo(() => {
            const s = new Set(banked);
            for (const k of flyingKeys) s.add(k);
            return s;
        }, [banked, flyingKeys]);

        // Totals: settled banked values plus in-flight tokens that have landed.
        const totals = useMemo(() => {
            let p1 = 0;
            let p2 = 0;
            for (const key of banked) {
                const [r, c] = key.split("-").map(Number);
                const v = display.at(r, c);
                if (v > 0) p1 += v;
                else if (v < 0) p2 += -v;
            }
            (flight?.tokens ?? []).forEach((t, i) => {
                if (tokenProgress(i) >= 1) {
                    if (t.owner === 1) p1 += t.value;
                    else p2 += -t.value;
                }
            });
            return { player1: p1, player2: p2 };
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [display, banked, flight, progress]);

        useEffect(() => {
            if (flight === null) onSettle?.(totals);
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [banked]);

        const cells = useMemo(() => computeCells(display, false), [display]);
        const rootClass = boardRootClass(theme, { blackHoleStyle, swallowedStyle }, className);
        const width = layout.width;
        const height = layout.height + scoreAreaHeight;

        return (
            <svg
                className={rootClass}
                viewBox={`0 0 ${width} ${height}`}
                width={width}
                height={height}
                role="img"
                aria-label={ariaLabel ?? "Black Hole scoring board"}
                style={style}
            >
                <BoardBackdrop width={width} height={height} />
                {renderCells(cells, layout, {
                    onCellClick: interactive ? (r, c) => void playMove(r, c) : undefined,
                    extraClass: (cell) =>
                        bankedOrFlying.has(`${cell.row}-${cell.col}`) ? "bhb-cell-banked" : undefined,
                    // A banked piece's value has moved to the total, so drop its digit
                    // (in-flight ones are shown as the flying token instead).
                    hideLabel: (cell) => bankedOrFlying.has(`${cell.row}-${cell.col}`),
                })}

                {/* Flying number tokens. */}
                {(flight?.tokens ?? []).map((t, i) => {
                    const lt = easeInOutCubic(tokenProgress(i));
                    const to = t.owner === 1 ? p1Target : p2Target;
                    const x = t.from.x + (to.x - t.from.x) * lt;
                    const y = t.from.y + (to.y - t.from.y) * lt;
                    const opacity = lt < 0.75 ? 1 : 1 - (lt - 0.75) / 0.25;
                    return (
                        <text
                            key={t.key}
                            className={`bhb-flying-token bhb-flying-p${t.owner}`}
                            x={0}
                            y={0}
                            transform={`translate(${x} ${y})`}
                            opacity={opacity}
                        >
                            {Math.abs(t.value)}
                        </text>
                    );
                })}

                {/* Running totals. */}
                <text className="bhb-score bhb-score-p1" x={layout.padding} y={scoreY}>
                    {totalLabels[0]} {totals.player1}
                </text>
                <text className="bhb-score bhb-score-p2" x={width - layout.padding} y={scoreY}>
                    {totalLabels[1]} {totals.player2}
                </text>
            </svg>
        );
    },
);

export default ScoringBoard;
