import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Board } from "./black_hole_game";
import { resolveLayout, type ResolvedLayout } from "./geometry";
import { computeCells } from "./cells";
import { BoardDefs } from "./boardChrome";
import { boardRootClass, renderCells, type BoardStyleProps, type BoardTheme } from "./IllustrationBoard";

/** One game of the tree: an opening, a player-2 reply, then perfect play to the end. */
export interface ProofTreeGame {
    /** Index of this game's opening (games must be grouped by opening, in order). */
    opening: number;
    /** All 20 moves, [row, col], in order. */
    moves: [number, number][];
    /** Final margin, player 1 minus player 2. */
    final: number;
    /** True if player 2's reply gave up more than the opening's value. */
    mistake?: boolean;
    /** Share payload for the full game ("1.6.<base-36 cells>"). */
    payload: string;
}

export interface ProofTreeAnimationProps extends BoardStyleProps {
    games: ProofTreeGame[];
    theme?: BoardTheme;
    /** Prefix for "Open in the app"; the payload truncated to the shown move is appended. */
    linkBase?: string;
    /** Grid columns for the final layout. Default: the fewest that fit the window height. */
    columns?: number;
    ariaLabel?: string;
    /** Text on the button that starts the animation. */
    startLabel?: string;
    className?: string;
    style?: React.CSSProperties;
}

const ROWS = 6;
const GAP = 0.1; // gap between boards, as a fraction of board width

type LayoutName = "empty" | "openings" | "focus" | "replies";
interface Step {
    layout: LayoutName;
    /** The opening this chapter is about (-1 in the intro). */
    group: number;
    ply: number;
    ms: number;
    /** Last step of a chapter: show its results. */
    end?: boolean;
}

/**
 * Intro (one board splits into the openings), then one chapter per opening:
 * back to the openings, zoom into the next one, split it into player 2's
 * replies, and play those out. Each split is followed by its move, so a
 * branching reads as "copy the board, then try every move".
 */
function buildSteps(groups: number): Step[] {
    const steps: Step[] = [
        { layout: "empty", group: -1, ply: 0, ms: 1200 },
        { layout: "openings", group: -1, ply: 0, ms: 1300 },
        { layout: "openings", group: -1, ply: 1, ms: 1600 },
    ];
    for (let g = 0; g < groups; g++) {
        if (g > 0) steps.push({ layout: "openings", group: g, ply: 1, ms: 1700 });
        steps.push({ layout: "focus", group: g, ply: 1, ms: 1100 });
        steps.push({ layout: "replies", group: g, ply: 1, ms: 1400 });
        steps.push({ layout: "replies", group: g, ply: 2, ms: 1100 });
        for (let ply = 3; ply <= 20; ply++) steps.push({ layout: "replies", group: g, ply, ms: 380 });
        steps.push({ layout: "replies", group: g, ply: 20, ms: 3000, end: true });
    }
    return steps;
}

interface Placement {
    x: number;
    y: number;
    scale: number;
}

/** Places n boards in c columns (last row centered) at the largest scale that fits W x H. */
function grid(n: number, c: number, W: number, H: number, bw: number, bh: number): Placement[] {
    const r = Math.ceil(n / c);
    const g = GAP * bw;
    const scale = Math.min(W / (c * bw + (c - 1) * g), H / (r * bh + (r - 1) * g));
    const cw = (bw + g) * scale;
    const ch = (bh + g) * scale;
    const top = (H - (r * ch - g * scale)) / 2;
    const out: Placement[] = [];
    for (let i = 0; i < n; i++) {
        const row = Math.floor(i / c);
        const inRow = row === r - 1 ? n - row * c : c;
        const left = (W - (inRow * cw - g * scale)) / 2;
        out.push({ x: left + (i % c) * cw, y: top + row * ch, scale });
    }
    return out;
}

/**
 * n boards as large as possible but each at most `maxWidth` of W, so the zoom
 * out happens in even steps. Ties go to more columns (fewer rows).
 */
function capped(n: number, cols: number, maxWidth: number, W: number, H: number, bw: number, bh: number): Placement[] {
    const cap = (maxWidth * W) / bw;
    let p = grid(n, 1, W, H, bw, bh);
    for (let c = 2; c <= Math.min(n, cols); c++) {
        const q = grid(n, c, W, H, bw, bh);
        if (Math.min(q[0].scale, cap) >= Math.min(p[0].scale, cap)) p = q;
    }
    if (p[0].scale <= cap) return p;
    // Shrink about the figure's center.
    const k = cap / p[0].scale;
    return p.map(({ x, y }) => ({
        x: W / 2 + (x + (bw * p[0].scale) / 2 - W / 2) * k - (bw * cap) / 2,
        y: H / 2 + (y + (bh * p[0].scale) / 2 - H / 2) * k - (bh * cap) / 2,
        scale: cap,
    }));
}

/**
 * Fewest columns (largest boards) whose biggest chapter grid stays within 60%
 * of the window's height, leaving room for the controls so a whole chapter fits
 * on screen; phones get more columns.
 */
function chooseColumns(n: number, width: number | undefined, aspect: number): number {
    if (width === undefined || typeof window === "undefined") return 5;
    const maxHeight = window.innerHeight * 0.6;
    for (const c of [3, 4, 5, 6]) {
        const boardWidth = width / (c + (c - 1) * GAP);
        const height = Math.ceil(n / c) * boardWidth * (aspect + GAP);
        if (height <= maxHeight) return c;
    }
    return 6;
}

const BoardBody = memo(function BoardBody({
    moves,
    ply,
    layout,
}: {
    moves: [number, number][];
    ply: number;
    layout: ResolvedLayout;
}) {
    let board = new Board(ROWS);
    for (let i = 0; i < ply; i++) board = board.play(moves[i][0], moves[i][1]);
    return <>{renderCells(computeCells(board, false), layout)}</>;
});

function useWidth(ref: React.RefObject<HTMLElement | null>): number | undefined {
    const [width, setWidth] = useState<number>();
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        setWidth(el.clientWidth);
        if (typeof ResizeObserver === "undefined") return;
        const ro = new ResizeObserver(() => setWidth(el.clientWidth));
        ro.observe(el);
        return () => ro.disconnect();
    }, [ref]);
    return width;
}

function resultClass(final: number): string {
    return final > 0 ? "bhb-pt-p1" : final < 0 ? "bhb-pt-p2" : "bhb-pt-draw";
}

function resultText(final: number): string {
    return final > 0
        ? `Player 1 wins by ${final}.`
        : final < 0
          ? `Player 2 wins by ${-final}.`
          : "A draw.";
}

/** "18 by 1, 2 by 2" style summary of final margins, or null if player 1 didn't win them all. */
function winSummary(finals: number[]): string | null {
    if (finals.some((f) => f <= 0)) return null;
    const counts = new Map<number, number>();
    for (const f of finals) counts.set(f, (counts.get(f) ?? 0) + 1);
    return [...counts.entries()]
        .sort((x, y) => x[0] - y[0])
        .map(([margin, n]) => `${n} by ${margin}`)
        .join(", ");
}

function marginsSummary(finals: number[]): string {
    const counts = new Map<number, number>();
    for (const f of finals) counts.set(f, (counts.get(f) ?? 0) + 1);
    return [...counts.entries()]
        .sort((x, y) => x[0] - y[0])
        .map(([margin, n]) => `${n} at ${margin > 0 ? "+" : ""}${margin}`)
        .join(", ");
}

const pad = (n: number) => (n > 0 ? `+${n}` : `${n}`);

/**
 * Animates the tree behind "player 1 can force +1", one chapter per opening:
 * an empty board copies itself into every distinct opening; then, opening by
 * opening, the board copies itself into every distinct player-2 reply and all
 * of them play out perfectly at once, ending with each game's final margin in
 * the winner's color. It waits for the reader to press play; buttons jump to
 * any opening. Clicking a board zooms into that game (the scrubber still works
 * there), with a link that opens it in the app at the move shown.
 *
 * Performance: one SVG; boards move with CSS transforms and fade with opacity,
 * and only boards on screen re-render when the move changes. The handwriting
 * wobble filter is off: ~1,500 filtered circles stall slow devices on every
 * repaint (measured: up to 500 ms at 6x CPU throttle).
 */
export function ProofTreeAnimation({
    games,
    theme = "classic",
    blackHoleStyle,
    swallowedStyle,
    linkBase = "https://playblackhole.com/#/from/",
    columns,
    ariaLabel,
    startLabel = "▶ Watch every game",
    className,
    style,
}: ProofTreeAnimationProps): React.ReactElement {
    // Games grouped by opening: members[g] lists game indices; rank[i] is a game's place in its group.
    const { members, rank } = useMemo(() => {
        const members: number[][] = [];
        const rank: number[] = [];
        games.forEach((game, i) => {
            (members[game.opening] ??= []).push(i);
            rank[i] = members[game.opening].length - 1;
        });
        return { members, rank };
    }, [games]);
    // An opening's value: player 2 picks the reply that's best for them.
    const groupValue = useMemo(() => members.map((m) => Math.min(...m.map((i) => games[i].final))), [members, games]);
    const steps = useMemo(() => buildSteps(members.length), [members.length]);
    const last = steps.length - 1;
    const chapterStart = useMemo(() => members.map((_, g) => steps.findIndex((s) => s.group === g)), [members, steps]);
    const chapterEnd = useMemo(() => members.map((_, g) => steps.findIndex((s) => s.group === g && s.end)), [members, steps]);

    const [step, setStep] = useState(0);
    const [started, setStarted] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [focus, setFocus] = useState<number | null>(null);
    // Openings whose results the reader has reached; their buttons show results instead of replaying.
    const [finished, setFinished] = useState<boolean[]>([]);
    const stageRef = useRef<HTMLDivElement>(null);
    const width = useWidth(stageRef);

    const layout = useMemo(() => resolveLayout(ROWS), []);
    const bw = layout.width;
    const bh = layout.height;
    const maxGroup = Math.max(...members.map((m) => m.length));
    const cols = columns ?? chooseColumns(maxGroup, width, bh / bw);
    const rows = Math.ceil(maxGroup / cols);
    const W = cols * bw + (cols - 1) * GAP * bw;
    const H = rows * bh + (rows - 1) * GAP * bh;

    const placements = useMemo(
        () => ({
            center: capped(1, cols, 0.5, W, H, bw, bh)[0],
            slots: capped(members.length, cols, 0.3, W, H, bw, bh),
            replies: members.map((m) => grid(m.length, cols, W, H, bw, bh)),
            zoom: capped(1, cols, 0.92, W, H, bw, bh)[0],
        }),
        [W, H, bw, bh, cols, members],
    );

    const current = steps[step];
    const g = current.group;
    const active = playing && step < last;
    useEffect(() => {
        if (!active) return;
        const t = setTimeout(() => setStep((s) => Math.min(s + 1, last)), current.ms);
        return () => clearTimeout(t);
    }, [active, step, current.ms, last]);

    useEffect(() => {
        if (current.end && g >= 0) setFinished((f) => (f[g] ? f : Object.assign([...f], { [g]: true })));
    }, [current.end, g]);

    useEffect(() => {
        if (focus === null) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setFocus(null);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [focus]);

    const playFrom = (s: number) => {
        setStarted(true);
        setFocus(null);
        setStep(s);
        setPlaying(true);
    };
    const showResults = (k: number) => {
        setFocus(null);
        setStep(chapterEnd[k]);
        setPlaying(false);
    };
    const toggleFocus = (i: number) => {
        if (focus === i) {
            setFocus(null);
        } else {
            setFocus(i);
            setPlaying(false);
        }
    };

    const chapter = g >= 0 ? `Opening ${g + 1} of ${members.length}` : "";
    const groupFinals = g >= 0 ? members[g].map((i) => games[i].final) : [];
    let status = "";
    if (!started) {
        status = "";
    } else if (focus !== null) {
        const game = games[focus];
        status = `Opening ${game.opening + 1}, reply ${rank[focus] + 1} of ${members[game.opening].length}, ${
            current.ply === 0 ? "before the first move" : `after move ${current.ply} of 20`
        }.${current.ply === 20 ? ` ${resultText(game.final)}` : ""}`;
    } else if (current.layout === "empty") {
        status = "An empty board.";
    } else if (current.layout === "openings" && g < 0) {
        status = `Player 1 has ${members.length} different first moves. Every other first move is a rotation or reflection of one of these.`;
    } else if (current.layout === "openings") {
        const done = members.map((_, k) => k).filter((k) => finished[k] && winSummary(members[k].map((i) => games[i].final)));
        const names = done.map((k) => `${k + 1}`);
        const list = names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
        status = `${done.length ? `Every reply to opening${done.length > 1 ? "s" : ""} ${list} ended with player 1 ahead. ` : ""}Next: opening ${g + 1}.`;
    } else if (current.layout === "focus") {
        status = `${chapter}.`;
    } else if (current.ply === 1) {
        status = `${chapter}: player 2 has ${members[g].length} different replies.`;
    } else if (!current.end) {
        status = `${chapter}, move ${current.ply} of 20. From here on, both players play perfectly. Click a board to look closer.`;
    } else {
        const wins = winSummary(groupFinals);
        status = wins
            ? `${chapter}: all ${groupFinals.length} replies end with player 1 ahead (${wins}).`
            : `${chapter}: final margins, player 1 minus player 2: ${marginsSummary(groupFinals)}.`;
        if (step === last && members.every((_, k) => finished[k])) {
            const all = winSummary(games.map((x) => x.final));
            status += all
                ? ` That's every opening: all ${games.length} games end with player 1 ahead.`
                : ` Every opening: ${marginsSummary(games.map((x) => x.final))}.`;
        }
    }

    const rootClass = boardRootClass(
        theme,
        { blackHoleStyle, swallowedStyle },
        ["bhb-proof-tree", focus !== null ? "bhb-pt-focused" : ""].filter(Boolean).join(" "),
    );

    return (
        <div className={["bhb-pt", `bhb-theme-${theme}`, className].filter(Boolean).join(" ")} style={style}>
            <div ref={stageRef} className="bhb-pt-stage">
                <svg
                    className={rootClass}
                    viewBox={`0 0 ${W} ${H}`}
                    role="group"
                    aria-label={ariaLabel ?? "Every opening and every reply, played out perfectly"}
                >
                    <BoardDefs />
                    {games.map((game, i) => {
                        const gi = game.opening;
                        const isRep = rank[i] === 0;
                        let p: Placement;
                        let shown: boolean;
                        if (focus === i) {
                            p = placements.zoom;
                            shown = true;
                        } else if (current.layout === "empty") {
                            p = placements.center;
                            shown = i === 0;
                        } else if (current.layout === "openings") {
                            p = placements.slots[gi];
                            shown = isRep;
                        } else if (gi !== g) {
                            p = placements.slots[gi];
                            shown = false;
                        } else if (current.layout === "focus") {
                            p = placements.center;
                            shown = isRep;
                        } else {
                            p = placements.replies[g][rank[i]];
                            shown = true;
                        }
                        const visible = shown && (focus === null || focus === i);
                        const interactive = started && visible;
                        const overviewDone = current.layout === "openings" && isRep && Boolean(finished[gi]);
                        const showResult =
                            visible &&
                            (overviewDone ||
                                (current.end && gi === g && current.layout === "replies") ||
                                (focus === i && current.ply === 20));
                        const result = overviewDone ? groupValue[gi] : game.final;
                        return (
                            <g
                                key={i}
                                role="button"
                                tabIndex={interactive ? 0 : -1}
                                aria-hidden={interactive ? undefined : true}
                                aria-label={focus === i ? "Back to all games" : `Zoom into opening ${gi + 1}, reply ${rank[i] + 1}`}
                                className={[
                                    "bhb-pt-board",
                                    visible ? "" : "bhb-pt-faded",
                                    showResult ? "bhb-pt-show-result" : "",
                                    current.layout === "openings" && isRep && gi === g ? "bhb-pt-next" : "",
                                ]
                                    .filter(Boolean)
                                    .join(" ")}
                                style={{ transform: `translate(${p.x}px, ${p.y}px) scale(${p.scale})` }}
                                onClick={interactive ? () => toggleFocus(i) : undefined}
                                onKeyDown={
                                    interactive
                                        ? (e) => {
                                              if (e.key === "Enter" || e.key === " ") {
                                                  e.preventDefault();
                                                  toggleFocus(i);
                                              }
                                          }
                                        : undefined
                                }
                            >
                                <rect className="bhb-pt-hit" width={bw} height={bh} rx={bw * 0.04} />
                                {/* Hidden boards hold still at move 1 (what they show when they return). */}
                                <BoardBody moves={game.moves} ply={shown ? current.ply : 1} layout={layout} />
                                <text className={`bhb-pt-result ${resultClass(result)}`} x={bw * 0.05} y={bh * 0.12}>
                                    {pad(result)}
                                </text>
                            </g>
                        );
                    })}
                </svg>
                {!started && (
                    <div className="bhb-pt-start">
                        <button type="button" onClick={() => playFrom(0)}>
                            {startLabel}
                        </button>
                    </div>
                )}
            </div>
            {started && (
                <div className="bhb-pt-controls">
                    {focus !== null ? (
                        <>
                            <button type="button" onClick={() => setFocus(null)}>
                                ← All games
                            </button>
                            <a
                                className="bhb-pt-link"
                                href={linkBase + games[focus].payload.slice(0, 4 + current.ply)}
                                target="_blank"
                                rel="noopener noreferrer"
                            >
                                Open in the app ↗
                            </a>
                        </>
                    ) : (
                        <>
                            {current.end && !active ? (
                                <button
                                    type="button"
                                    aria-label={`Replay opening ${g + 1}`}
                                    onClick={() => playFrom(chapterStart[g])}
                                >
                                    Replay
                                </button>
                            ) : (
                                <button type="button" onClick={() => setPlaying(!playing)}>
                                    {active ? "Pause" : "Play"}
                                </button>
                            )}
                            <span className="bhb-pt-chapters" role="group" aria-label="Jump to an opening">
                                {members.map((_, k) => (
                                    <button
                                        key={k}
                                        type="button"
                                        aria-label={finished[k] ? `Opening ${k + 1}: results` : `Opening ${k + 1}: play`}
                                        aria-pressed={g === k}
                                        onClick={() => (finished[k] ? showResults(k) : playFrom(chapterStart[k]))}
                                    >
                                        {k + 1}
                                    </button>
                                ))}
                            </span>
                        </>
                    )}
                    <input
                        type="range"
                        min={0}
                        max={last}
                        value={step}
                        aria-label="Animation position"
                        onChange={(e) => setStep(Number(e.target.value))}
                    />
                </div>
            )}
            <p className="bhb-pt-status" aria-live="polite">
                {status}
            </p>
        </div>
    );
}

export default ProofTreeAnimation;
