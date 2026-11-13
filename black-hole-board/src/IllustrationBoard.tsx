import React from "react";
import { Board } from "./black_hole_game";
import { resolveLayout, type LayoutOptions, type ResolvedLayout } from "./geometry";
import { cellGroupClass, computeCells, type CellState } from "./cells";
import { BoardBackdrop } from "./boardChrome";
import { scribblePath, spiralPath, strikePath } from "./marks";

export type BoardTheme = "classic" | "handwriting";

/** How the final empty cell (the black hole) is drawn. */
export type BlackHoleStyle = "filled" | "spiral" | "scribble";

/** How pieces swallowed by the black hole are shown. */
export type SwallowedStyle = "fade" | "strike";

/** Treatment overrides shared by every board component. */
export interface BoardStyleProps {
    /** Black-hole treatment. Default: "filled" (classic), "spiral" (handwriting). */
    blackHoleStyle?: BlackHoleStyle;
    /** Swallowed-piece treatment. Default: "fade" (classic), "strike" (handwriting). */
    swallowedStyle?: SwallowedStyle;
}

const THEME_DEFAULTS: Record<BoardTheme, Required<BoardStyleProps>> = {
    classic: { blackHoleStyle: "filled", swallowedStyle: "fade" },
    handwriting: { blackHoleStyle: "spiral", swallowedStyle: "strike" },
};

/** Root class list for a board <svg>: base, theme skin, and resolved treatments. */
export function boardRootClass(theme: BoardTheme, styles: BoardStyleProps, className?: string): string {
    const defaults = THEME_DEFAULTS[theme];
    return [
        "bhb-board",
        `bhb-theme-${theme}`,
        `bhb-hole-${styles.blackHoleStyle ?? defaults.blackHoleStyle}`,
        `bhb-swallowed-${styles.swallowedStyle ?? defaults.swallowedStyle}`,
        className,
    ]
        .filter(Boolean)
        .join(" ");
}

/** Per-cell transform overrides used by animations (e.g. counter-rotating labels). */
export interface CellRenderOptions {
    /** Extra SVG transform applied to a cell's number label, about its center. */
    labelTransform?: (cell: CellState) => string | undefined;
    /** Extra class names appended to a cell group (e.g. "banked" highlighting). */
    extraClass?: (cell: CellState) => string | undefined;
    /** Hide a cell's number label (e.g. once its value has flown to a total). */
    hideLabel?: (cell: CellState) => boolean;
    onCellClick?: (row: number, col: number) => void;
}

/**
 * Renders the cell layer (circles + labels) as SVG elements for a resolved
 * layout. Shared by the static board and the animated transposition board so
 * there is a single source of truth for how a cell looks. Every treatment's
 * marks are emitted; the root's bhb-hole-* / bhb-swallowed-* classes pick which
 * ones show (themes.css).
 */
export function renderCells(
    cells: CellState[],
    layout: ResolvedLayout,
    opts: CellRenderOptions = {},
): React.ReactNode[] {
    const nodes = cells.map((cell) => {
        const { x, y } = layout.cell(cell.row, cell.col);
        const clickable = Boolean(opts.onCellClick) && cell.kind === "empty";
        const labelTransform = opts.labelTransform?.(cell);
        const extra = opts.extraClass?.(cell);
        const groupClass = extra ? `${cellGroupClass(cell, clickable)} ${extra}` : cellGroupClass(cell, clickable);
        const showLabel = cell.label && !opts.hideLabel?.(cell);
        return (
            <g
                key={`${cell.row}-${cell.col}`}
                className={groupClass}
                transform={`translate(${x} ${y})`}
                onClick={clickable ? () => opts.onCellClick!(cell.row, cell.col) : undefined}
            >
                <circle className="bhb-cell-circle" r={layout.radius} cx={0} cy={0} />
                {showLabel && (
                    <text className="bhb-cell-label" x={0} y={0} transform={labelTransform}>
                        {cell.label}
                    </text>
                )}
                {showLabel && cell.suckedIn && (
                    <path className="bhb-cell-strike" d={strikePath(layout.radius)} transform={labelTransform} />
                )}
            </g>
        );
    });
    // Black-hole marks go on top of every cell: the spiral reaches out across
    // the neighboring (swallowed) cells, so later cells must not cover it.
    const hole = cells.find((cell) => cell.kind === "black-hole");
    if (hole) {
        const { x, y } = layout.cell(hole.row, hole.col);
        nodes.push(
            <g key="black-hole-marks" className="bhb-hole-marks" transform={`translate(${x} ${y})`}>
                <path className="bhb-hole-mark bhb-hole-mark-spiral" d={spiralPath(layout.radius, layout.pitch)} />
                <path className="bhb-hole-mark bhb-hole-mark-scribble" d={scribblePath(layout.radius)} />
            </g>,
        );
    }
    return nodes;
}

export interface IllustrationBoardProps extends LayoutOptions, BoardStyleProps {
    /** Position to render. */
    board: Board;
    /** Visual skin. Geometry is identical across themes. Default "classic". */
    theme?: BoardTheme;
    /** Outline pieces that are "safe" (locked-in, no empty neighbor). */
    showSafe?: boolean;
    /** Optional click handler; when set, empty cells render as clickable. */
    onCellClick?: (row: number, col: number) => void;
    /** Accessible label for the board image. */
    ariaLabel?: string;
    className?: string;
    style?: React.CSSProperties;
}

/**
 * Coordinate-based SVG renderer for a Black Hole position. Cells sit on a true
 * equilateral lattice (see geometry.ts), which keeps transposition animations
 * geometrically exact. Pure function of its props — no game/solver/WASM code.
 */
export const IllustrationBoard: React.FC<IllustrationBoardProps> = ({
    board,
    theme = "classic",
    blackHoleStyle,
    swallowedStyle,
    showSafe = false,
    onCellClick,
    ariaLabel,
    className,
    style,
    pitch,
    radius,
    padding,
}) => {
    const layout = resolveLayout(board.rows, { pitch, radius, padding });
    const cells = computeCells(board, showSafe);
    const rootClass = boardRootClass(theme, { blackHoleStyle, swallowedStyle }, className);

    return (
        <svg
            className={rootClass}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={layout.width}
            height={layout.height}
            role="img"
            aria-label={ariaLabel ?? "Black Hole board"}
            style={style}
        >
            <BoardBackdrop width={layout.width} height={layout.height} />
            {renderCells(cells, layout, { onCellClick })}
        </svg>
    );
};

export default IllustrationBoard;
