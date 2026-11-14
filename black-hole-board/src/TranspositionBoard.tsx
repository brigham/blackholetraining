import React, {
    forwardRef,
    useCallback,
    useEffect,
    useImperativeHandle,
    useMemo,
    useRef,
    useState,
} from "react";
import { Board } from "./black_hole_game";
import {
    resolveLayout,
    transformBoard,
    type LayoutOptions,
    type SymmetryName,
} from "./geometry";
import { computeCells } from "./cells";
import { boardRootClass, renderCells, type BoardStyleProps, type BoardTheme } from "./IllustrationBoard";
import { BoardBackdrop, BoardDefs } from "./boardChrome";
import { easeInOutCubic, useAnimationProgress } from "./useAnimationProgress";

export type RotateDirection = "cw" | "ccw";
/** Which triangle corner the flip axis passes through (i = top vertex). */
export type FlipAxis = "i" | "j" | "k";

export interface TranspositionBoardHandle {
    /** Rotate 120 degrees. Resolves when the motion (and relabel) completes. */
    rotate: (direction?: RotateDirection) => Promise<void>;
    /** 3D card-flip across the median through the given corner. */
    flip: (axis: FlipAxis) => Promise<void>;
    /** Snap back to the original (prop) position with no animation. */
    reset: () => void;
}

export interface TranspositionBoardProps extends LayoutOptions, BoardStyleProps {
    board: Board;
    theme?: BoardTheme;
    showSafe?: boolean;
    ariaLabel?: string;
    className?: string;
    style?: React.CSSProperties;
    /**
     * How the numbers behave during a rotation:
     *  - "synced":  numbers counter-rotate in lockstep, staying upright the whole time.
     *  - "delayed": numbers spin WITH the board, then rotate back to upright after
     *               the board settles (matches the "rotate, then numbers right
     *               themselves" demo).
     * Default "synced".
     */
    rotateLabelMode?: "synced" | "delayed";
    /** Rotation duration in ms. Default 700. */
    rotateDurationMs?: number;
    /** Flip duration in ms. Default 800. */
    flipDurationMs?: number;
    /** CSS perspective (px) for the 3D flip. Default 1200. */
    perspective?: number;
    /** Fired after any transposition settles, with the new position. */
    onSettle?: (board: Board) => void;
    /**
     * Automatically cycle through every distinct position equivalent to `board`
     * under the board's symmetries (e.g. a lone corner piece has 3, a piece just
     * off a corner has 6), animating one flip/rotation per step and looping.
     * Default false.
     */
    cycleEquivalents?: boolean;
    /** Pause between cycle steps in ms (after each animation settles). Default 1200. */
    cycleIntervalMs?: number;
    /** Show an "X/Y" counter in the top-left while cycling. Default true. */
    showCycleCounter?: boolean;
}

const ROTATE: Record<RotateDirection, { name: SymmetryName; deg: number }> = {
    // ijk "rotate120" reads as -120 deg (clockwise) on a screen-y-down lattice.
    cw: { name: "rotate120", deg: -120 },
    ccw: { name: "rotate240", deg: 120 },
};

const FLIP: Record<FlipAxis, { name: SymmetryName; axisDeg: number }> = {
    i: { name: "flipI", axisDeg: 90 }, // vertical median -> flips left/right
    j: { name: "flipJ", axisDeg: -30 },
    k: { name: "flipK", axisDeg: 30 },
};

type Anim =
    | { kind: "rotate"; name: SymmetryName; deg: number }
    | { kind: "flip"; name: SymmetryName; axisDeg: number };

/** Candidate single steps when cycling, in preference order (flips first). */
const CYCLE_MOVES: Anim[] = [
    { kind: "flip", ...FLIP.i },
    { kind: "flip", ...FLIP.j },
    { kind: "flip", ...FLIP.k },
    { kind: "rotate", ...ROTATE.cw },
    { kind: "rotate", ...ROTATE.ccw },
];

function boardKey(board: Board): string {
    const parts: number[] = [];
    for (let r = 0; r < board.rows; r++) {
        for (let c = 0; c <= r; c++) parts.push(board.at(r, c));
    }
    return parts.join(",");
}

/**
 * Plans a closed tour of the distinct positions equivalent to `board`:
 * `positions[0]` is `board`, and `moves[n]` takes `positions[n]` to
 * `positions[(n + 1) % length]`. Every non-identity symmetry is a single move,
 * so any orbit member is always one step from any other and the greedy walk
 * reaches all of them, then closes back to the start.
 */
export function planEquivalentCycle(board: Board): { positions: Board[]; moves: Anim[] } {
    const positions: Board[] = [board];
    const seen = new Set([boardKey(board)]);
    const moves: Anim[] = [];
    const startKey = boardKey(board);
    let current = board;
    for (;;) {
        let advanced = false;
        for (const move of CYCLE_MOVES) {
            const next = transformBoard(current, move.name);
            const key = boardKey(next);
            if (!seen.has(key)) {
                seen.add(key);
                positions.push(next);
                moves.push(move);
                current = next;
                advanced = true;
                break;
            }
        }
        if (!advanced) break;
    }
    if (positions.length > 1) {
        const back = CYCLE_MOVES.find((m) => boardKey(transformBoard(current, m.name)) === startKey);
        if (back) moves.push(back);
    }
    return { positions, moves };
}

/**
 * A board that animates transpositions. Rotation spins the whole board while
 * each number counter-rotates to stay upright; flipping does a 3D card flip
 * whose back face shows the transposed position with upright digits (they swap
 * at the edge-on midpoint). Either way it settles on the transposed position.
 */
export const TranspositionBoard = forwardRef<TranspositionBoardHandle, TranspositionBoardProps>(
    function TranspositionBoard(
        {
            board,
            theme = "classic",
            blackHoleStyle,
            swallowedStyle,
            showSafe = false,
            ariaLabel,
            className,
            style,
            rotateLabelMode = "synced",
            rotateDurationMs = 700,
            flipDurationMs = 800,
            perspective = 1200,
            onSettle,
            cycleEquivalents = false,
            cycleIntervalMs = 1200,
            showCycleCounter = true,
            pitch,
            radius,
            padding,
        },
        ref,
    ) {
        const layout = useMemo(
            () => resolveLayout(board.rows, { pitch, radius, padding }),
            [board.rows, pitch, radius, padding],
        );

        const [display, setDisplay] = useState(board);
        const [anim, setAnim] = useState<Anim | null>(null);
        const { progress, run } = useAnimationProgress();
        // Bumped whenever the source position changes, so an animation started
        // against the old position doesn't settle onto the new one.
        const generation = useRef(0);

        // Re-sync when the source position changes.
        useEffect(() => {
            generation.current++;
            setDisplay(board);
            setAnim(null);
        }, [board]);

        const play = useCallback(
            (next: Anim, durationMs: number): Promise<void> => {
                return new Promise((resolve) => {
                    const target = transformBoard(display, next.name);
                    const gen = generation.current;
                    setAnim(next);
                    run({
                        durationMs,
                        onComplete: () => {
                            if (gen !== generation.current) {
                                resolve();
                                return;
                            }
                            setDisplay(target);
                            setAnim(null);
                            onSettle?.(target);
                            resolve();
                        },
                    });
                });
            },
            [display, run, onSettle],
        );

        // Latest play/durations for the cycling loop, which outlives renders.
        const playMoveRef = useRef<(move: Anim) => Promise<void>>(() => Promise.resolve());
        playMoveRef.current = (move: Anim) =>
            play(move, move.kind === "flip" ? flipDurationMs : rotateDurationMs);

        const cyclePlan = useMemo(
            () => (cycleEquivalents ? planEquivalentCycle(board) : null),
            [cycleEquivalents, board],
        );
        const [cycleIndex, setCycleIndex] = useState(0);

        useEffect(() => {
            setCycleIndex(0);
            if (!cyclePlan || cyclePlan.moves.length === 0) return;
            const { moves } = cyclePlan;
            let cancelled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            let step = 0;
            const schedule = () => {
                timer = setTimeout(async () => {
                    if (cancelled) return;
                    await playMoveRef.current(moves[step % moves.length]);
                    if (cancelled) return;
                    step = (step + 1) % moves.length;
                    setCycleIndex(step);
                    schedule();
                }, cycleIntervalMs);
            };
            schedule();
            return () => {
                cancelled = true;
                clearTimeout(timer);
            };
        }, [cyclePlan, cycleIntervalMs]);

        useImperativeHandle(
            ref,
            () => ({
                rotate: (direction: RotateDirection = "cw") =>
                    play({ kind: "rotate", ...ROTATE[direction] }, rotateDurationMs),
                flip: (axis: FlipAxis) =>
                    play({ kind: "flip", ...FLIP[axis] }, flipDurationMs),
                reset: () => {
                    setAnim(null);
                    setDisplay(board);
                },
            }),
            [play, rotateDurationMs, flipDurationMs, board],
        );

        const rootClass = boardRootClass(theme, { blackHoleStyle, swallowedStyle }, className);
        const cells = useMemo(() => computeCells(display, showSafe), [display, showSafe]);
        const { x: cx, y: cy } = layout.centroid;
        const eased = easeInOutCubic(progress);

        const svgBox = {
            viewBox: `0 0 ${layout.width} ${layout.height}`,
            width: layout.width,
            height: layout.height,
        };

        // "X/Y" in the (always empty) top-left corner; outside any flip/rotor.
        const counter =
            cyclePlan && showCycleCounter ? (
                <text
                    className="bhb-cycle-counter"
                    x={layout.padding}
                    y={layout.padding + layout.radius * 0.6}
                    aria-live="polite"
                >
                    {cycleIndex + 1}/{cyclePlan.positions.length}
                </text>
            ) : null;

        // ---- Flip: 3D card with original (front) and transposed (back) faces ----
        if (anim?.kind === "flip") {
            const transposed = transformBoard(display, anim.name);
            const backCells = computeCells(transposed, showSafe);
            const ax = Math.cos((anim.axisDeg * Math.PI) / 180);
            const ay = Math.sin((anim.axisDeg * Math.PI) / 180);
            const cardDeg = 180 * eased;
            const origin = `${cx}px ${cy}px`;
            return (
                <div
                    className={`bhb-transposition ${rootClass}`}
                    style={{ ...style, perspective: `${perspective}px`, width: layout.width }}
                    aria-label={ariaLabel ?? "Black Hole board"}
                    role="img"
                >
                    {/* Background stays fixed — only the symbols flip. */}
                    <svg className="bhb-flip-bg" {...svgBox} aria-hidden="true">
                        <BoardBackdrop width={layout.width} height={layout.height} />
                        {counter}
                    </svg>
                    <div
                        className="bhb-flip-card"
                        style={{
                            transformOrigin: origin,
                            transform: `rotate3d(${ax}, ${ay}, 0, ${cardDeg}deg)`,
                        }}
                    >
                        {/* Transparent faces (defs only, no background rects). */}
                        <svg className="bhb-flip-face bhb-flip-front" {...svgBox}>
                            <BoardDefs />
                            {renderCells(cells, layout)}
                        </svg>
                        <svg
                            className="bhb-flip-face bhb-flip-back"
                            {...svgBox}
                            style={{
                                transformOrigin: origin,
                                transform: `rotate3d(${ax}, ${ay}, 0, 180deg)`,
                            }}
                        >
                            <BoardDefs />
                            {renderCells(backCells, layout)}
                        </svg>
                    </div>
                </div>
            );
        }

        // ---- Rotation: spin the rotor; the rotor rotates labels by boardDeg, a
        // local counter-rotation removes labelCounter, so net label orientation =
        // boardDeg - labelCounter.
        //   synced:  labelCounter = boardDeg            -> always upright.
        //   delayed: phase 1 spins the board (counter 0, labels follow); phase 2
        //            holds the board and unwinds the labels to upright.
        let boardDeg = 0;
        let labelCounter = 0;
        if (anim?.kind === "rotate") {
            const total = anim.deg;
            if (rotateLabelMode === "synced") {
                boardDeg = total * eased;
                labelCounter = boardDeg;
            } else {
                const SPLIT = 0.6; // fraction of the timeline spent rotating the board
                const p1 = Math.min(1, progress / SPLIT);
                const p2 = Math.max(0, (progress - SPLIT) / (1 - SPLIT));
                boardDeg = total * easeInOutCubic(p1);
                labelCounter = total * easeInOutCubic(p2);
            }
        }
        return (
            <svg
                className={rootClass}
                {...svgBox}
                role="img"
                aria-label={ariaLabel ?? "Black Hole board"}
                style={style}
            >
                <BoardBackdrop width={layout.width} height={layout.height} />
                {counter}
                <g transform={boardDeg ? `rotate(${boardDeg} ${cx} ${cy})` : undefined}>
                    {renderCells(cells, layout, {
                        // Counter-rotate about each label's own center (local origin).
                        labelTransform: labelCounter ? () => `rotate(${-labelCounter})` : undefined,
                    })}
                </g>
            </svg>
        );
    },
);

export default TranspositionBoard;
