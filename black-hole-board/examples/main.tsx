import React, { useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
    Board,
    IllustrationBoard,
    ScoringBoard,
    TranspositionBoard,
    type BlackHoleStyle,
    type BoardTheme,
    type SwallowedStyle,
    type ScoringBoardHandle,
    type TranspositionBoardHandle,
} from "../src/index";
import "../src/themes.css";

function makeBoard(): Board {
    let b = new Board(6);
    for (const [r, c] of [
        [0, 0],
        [2, 1],
        [3, 3],
        [1, 0],
        [4, 2],
        [5, 5],
        [2, 0],
        [3, 1],
        [4, 4],
    ] as const) {
        b = b.play(r, c);
    }
    return b;
}

/** Intermediate position: dense up top (a cluster of safe pieces), scattered and
 *  gappy below (pieces still in play), so banking shows a clear safe/unsafe mix. */
function makeIntermediateBoard(): Board {
    let b = new Board(6);
    for (const [r, c] of [
        [0, 0],
        [1, 0],
        [1, 1],
        [2, 0],
        [2, 1],
        [2, 2],
        [3, 1],
        [3, 2],
        [4, 2],
        [3, 0],
        [4, 1],
        [5, 4],
        [4, 3],
    ] as const) {
        b = b.play(r, c);
    }
    return b;
}

/** A finished 6-row game (fill every cell but one) to show the black hole and
 *  swallowed-piece treatments. */
function makeFinishedBoard(): Board {
    let b = new Board(6);
    const order = [0, 5, 12, 3, 18, 7, 1, 14, 9, 20, 2, 11, 16, 4, 19, 6, 13, 8, 17, 15];
    for (const index of order) {
        const row = Math.floor((Math.sqrt(8 * index + 1) - 1) / 2);
        b = b.play(row, index - (row * (row + 1)) / 2);
    }
    return b; // cell 10 (row 4, col 0) is the black hole
}

/** Single-piece positions: orbits of 3 (corner), 6 (off-corner edge), 3 (interior on a median). */
const CYCLE_DEMOS: { label: string; board: Board }[] = [
    { label: "corner", board: new Board(6).play(0, 0) },
    { label: "edge, off corner", board: new Board(6).play(1, 0) },
    { label: "interior", board: new Board(6).play(2, 1) },
];

const HOLE_STYLES: BlackHoleStyle[] = ["filled", "spiral", "scribble"];
const SWALLOWED_STYLES: SwallowedStyle[] = ["fade", "strike"];

function App() {
    const [theme, setTheme] = useState<BoardTheme>("classic");
    const [showSafe, setShowSafe] = useState(true);
    const [rotateLabelMode, setRotateLabelMode] = useState<"synced" | "delayed">("synced");
    const [holeStyle, setHoleStyle] = useState<BlackHoleStyle | undefined>(undefined);
    const [swallowedStyle, setSwallowedStyle] = useState<SwallowedStyle | undefined>(undefined);
    const board = useMemo(makeBoard, []);
    const finishedBoard = useMemo(makeFinishedBoard, []);
    const fullBoard = useMemo(makeIntermediateBoard, []);
    const ref = useRef<TranspositionBoardHandle>(null);
    const scoreRef = useRef<ScoringBoardHandle>(null);

    const btn = { padding: "6px 12px", margin: 4, cursor: "pointer" } as const;

    return (
        <div style={{ fontFamily: "system-ui", padding: 24, display: "flex", gap: 48, flexWrap: "wrap" }}>
            <div>
                <h3>TranspositionBoard (animated)</h3>
                <TranspositionBoard
                    ref={ref}
                    board={board}
                    theme={theme}
                    showSafe={showSafe}
                    rotateLabelMode={rotateLabelMode}
                />
                <div style={{ marginTop: 12 }}>
                    <button style={btn} onClick={() => ref.current?.rotate("cw")}>Rotate CW</button>
                    <button style={btn} onClick={() => ref.current?.rotate("ccw")}>Rotate CCW</button>
                    <button style={btn} onClick={() => ref.current?.flip("i")}>Flip i</button>
                    <button style={btn} onClick={() => ref.current?.flip("j")}>Flip j</button>
                    <button style={btn} onClick={() => ref.current?.flip("k")}>Flip k</button>
                    <button style={btn} onClick={() => ref.current?.reset()}>Reset</button>
                </div>
                <div style={{ marginTop: 12 }}>
                    <button style={btn} onClick={() => setTheme((t) => (t === "classic" ? "handwriting" : "classic"))}>
                        Theme: {theme}
                    </button>
                    <button style={btn} onClick={() => setShowSafe((s) => !s)}>
                        showSafe: {String(showSafe)}
                    </button>
                    <button
                        style={btn}
                        onClick={() => setRotateLabelMode((m) => (m === "synced" ? "delayed" : "synced"))}
                    >
                        numbers: {rotateLabelMode}
                    </button>
                </div>
            </div>
            <div>
                <h3>TranspositionBoard (cycleEquivalents)</h3>
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                    {CYCLE_DEMOS.map(({ label, board: demoBoard }) => (
                        <div key={label}>
                            <div>{label}</div>
                            <TranspositionBoard
                                board={demoBoard}
                                theme={theme}
                                pitch={40}
                                radius={17}
                                rotateLabelMode={rotateLabelMode}
                                cycleEquivalents
                            />
                        </div>
                    ))}
                </div>
            </div>
            <div>
                <h3>IllustrationBoard (static)</h3>
                <IllustrationBoard board={board} theme={theme} showSafe={showSafe} />
            </div>
            <div>
                <h3>Finished game (black hole + swallowed pieces)</h3>
                <IllustrationBoard
                    board={finishedBoard}
                    theme={theme}
                    blackHoleStyle={holeStyle}
                    swallowedStyle={swallowedStyle}
                />
                <div style={{ marginTop: 12 }}>
                    <button
                        style={btn}
                        onClick={() =>
                            setHoleStyle((s) => (s === undefined ? HOLE_STYLES[0] : HOLE_STYLES[HOLE_STYLES.indexOf(s) + 1]))
                        }
                    >
                        hole: {holeStyle ?? "theme default"}
                    </button>
                    <button
                        style={btn}
                        onClick={() =>
                            setSwallowedStyle((s) =>
                                s === undefined ? SWALLOWED_STYLES[0] : SWALLOWED_STYLES[SWALLOWED_STYLES.indexOf(s) + 1],
                            )
                        }
                    >
                        swallowed: {swallowedStyle ?? "theme default"}
                    </button>
                </div>
            </div>
            <div>
                <h3>ScoringBoard (play a move &rarr; locked pieces bank)</h3>
                <ScoringBoard ref={scoreRef} board={fullBoard} theme={theme} />
                <div style={{ marginTop: 8, maxWidth: 320, fontSize: 14, color: "#555" }}>
                    Already-locked pieces start banked (dimmed). Click an empty cell to play a
                    move; any piece that becomes surrounded flies into its total. (Try the empty
                    cell just below the cluster.)
                </div>
                <div style={{ marginTop: 8 }}>
                    <button style={btn} onClick={() => scoreRef.current?.reset()}>Reset</button>
                </div>
            </div>
        </div>
    );
}

createRoot(document.getElementById("root")!).render(<App />);
