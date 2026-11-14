import React, { useMemo, useState } from "react";
import { Board } from "./black_hole_game";
import { IllustrationBoard, type BoardTheme } from "./IllustrationBoard";
import {
    GRID,
    encodeFlat,
    encodePlanes23,
    encodePlanes26,
    encodePlanes28,
    onBoard,
    type EncodingId,
    type Plane,
    type PlaneGroup,
} from "./encodings";

const ENCODINGS: { id: EncodingId; tab: string; summary: string }[] = [
    {
        id: "flat",
        tab: "21 numbers",
        summary:
            "First try: one integer per cell, the signed piece value (player 1 positive, player 2 negative, 0 empty), in triangle order. The input to a 2×128 MLP.",
    },
    {
        id: "planes23",
        tab: "23 planes",
        summary:
            "Second try: a one-hot encoding on a 6×6 grid, which the triangle fills the lower-left half of. One plane per player and piece value, then masks and side to move. The input to a three-layer CNN.",
    },
    {
        id: "planes26",
        tab: "26 planes",
        summary:
            "Safe pieces (no empty neighbors) leave the value planes for one binary plane per player, and a constant plane carries the margin they've banked.",
    },
    {
        id: "planes28",
        tab: "28 planes (AlphaVoid)",
        summary:
            "Everything from the mover's point of view, so the planes swap sides every move. Adds the next piece's value and a signed plane of the exposed piece values.",
    },
];

export interface EncodingFigureProps {
    /** A game to step through, [row, col] per move (at least 1 move). */
    moves: [number, number][];
    /** Position shown first: the number of moves played. Default 9. */
    initialPly?: number;
    initialEncoding?: EncodingId;
    theme?: BoardTheme;
    className?: string;
    style?: React.CSSProperties;
}

const fmt = (v: number) => (Number.isInteger(v) ? `${v}` : v.toFixed(2).replace(/^(-?)0\./, "$1."));

function PlaneView({ plane }: { plane: Plane }) {
    const s = 10;
    return (
        <figure className="bhb-enc-plane">
            <svg viewBox={`0 0 ${GRID * s} ${GRID * s}`} aria-hidden="true">
                {plane.values.map((v, i) => {
                    const r = Math.floor(i / GRID);
                    const c = i % GRID;
                    const cls = [
                        "bhb-enc-sq",
                        onBoard(r, c) ? "" : "bhb-enc-off",
                        v > 0 ? "bhb-enc-pos" : v < 0 ? "bhb-enc-neg" : "",
                    ]
                        .filter(Boolean)
                        .join(" ");
                    return (
                        <rect
                            key={i}
                            className={cls}
                            x={c * s}
                            y={r * s}
                            width={s}
                            height={s}
                            fillOpacity={v === 0 ? undefined : Math.min(1, 0.15 + 0.85 * Math.abs(v))}
                        />
                    );
                })}
            </svg>
            <figcaption>
                <span className="bhb-enc-idx">#{plane.index}</span> {plane.label}
                {plane.constant && <span className="bhb-enc-const"> = {fmt(plane.values[0])}</span>}
            </figcaption>
        </figure>
    );
}

/**
 * Shows how the project's networks see a position: the first try's 21
 * numbers, the 23- and 26-plane CNN inputs, and AlphaVoid's 28 mover-relative
 * planes, for any position of a game. The encodings are exact ports of the
 * training code (see encodings.ts).
 */
export function EncodingFigure({
    moves,
    initialPly = 9,
    initialEncoding = "flat",
    theme = "classic",
    className,
    style,
}: EncodingFigureProps): React.ReactElement {
    // The network never sees a finished game, so stop before the last move.
    const maxPly = Math.min(moves.length, 20) - 1;
    const [ply, setPly] = useState(Math.min(initialPly, maxPly));
    const [enc, setEnc] = useState<EncodingId>(initialEncoding);
    const board = useMemo(() => {
        let b = new Board(GRID);
        for (const [r, c] of moves.slice(0, ply)) b = b.play(r, c);
        return b;
    }, [moves, ply]);
    const info = ENCODINGS.find((e) => e.id === enc)!;
    const groups: PlaneGroup[] | null =
        enc === "planes23"
            ? encodePlanes23(board)
            : enc === "planes26"
              ? encodePlanes26(board)
              : enc === "planes28"
                ? encodePlanes28(board)
                : null;
    const flat = enc === "flat" ? encodeFlat(board) : null;
    const mover = board.nextMove() > 0 ? "Player 1" : "Player 2";

    return (
        <div className={["bhb-enc", `bhb-theme-${theme}`, className].filter(Boolean).join(" ")} style={style}>
            <div className="bhb-enc-tabs" role="tablist" aria-label="Encoding">
                {ENCODINGS.map((e) => (
                    <button key={e.id} type="button" role="tab" aria-selected={e.id === enc} onClick={() => setEnc(e.id)}>
                        {e.tab}
                    </button>
                ))}
            </div>
            <p className="bhb-enc-summary">{info.summary}</p>
            <div className="bhb-enc-body">
                <div className="bhb-enc-position">
                    <IllustrationBoard
                        board={board}
                        theme={theme}
                        showSafe={enc === "planes26" || enc === "planes28"}
                        ariaLabel={`Position after ${ply} moves`}
                    />
                    <label className="bhb-enc-slider">
                        <span>
                            After move {ply} · {mover} to place {Math.abs(board.nextMove())}
                        </span>
                        <input
                            type="range"
                            min={0}
                            max={maxPly}
                            value={ply}
                            onChange={(e) => setPly(Number(e.target.value))}
                            aria-label="Moves played"
                        />
                    </label>
                </div>
                <div className="bhb-enc-planes" role="tabpanel" aria-label={info.tab}>
                    {flat && (
                        <figure className="bhb-enc-vector">
                            <div className="bhb-enc-cells">
                                {flat.map((v, i) => (
                                    <span key={i} className={v > 0 ? "bhb-enc-p1" : v < 0 ? "bhb-enc-p2" : "bhb-enc-zero"}>
                                        <small>{i}</small>
                                        {v}
                                    </span>
                                ))}
                            </div>
                            <figcaption>Cell 0 is the top of the triangle; then row by row, left to right.</figcaption>
                        </figure>
                    )}
                    {groups?.map((g) => (
                        <section key={g.title} className="bhb-enc-group">
                            <h4>{g.title}</h4>
                            <div className="bhb-enc-grid">
                                {g.planes.map((p) => (
                                    <PlaneView key={p.index} plane={p} />
                                ))}
                            </div>
                        </section>
                    ))}
                </div>
            </div>
        </div>
    );
}

export default EncodingFigure;
