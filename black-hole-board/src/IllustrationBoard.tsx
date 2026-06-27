import React from "react";
import { Board } from "./black_hole_game";
import { resolveLayout, type LayoutOptions, type ResolvedLayout } from "./geometry";
import { cellGroupClass, computeCells, type CellState } from "./cells";
import { BoardBackdrop } from "./boardChrome";

export type BoardTheme = "classic" | "handwriting";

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
 * there is a single source of truth for how a cell looks.
 */
export function renderCells(
    cells: CellState[],
    layout: ResolvedLayout,
    opts: CellRenderOptions = {},
): React.ReactNode[] {
    return cells.map((cell) => {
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
            </g>
        );
    });
}

export interface IllustrationBoardProps extends LayoutOptions {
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
    const rootClass = ["bhb-board", `bhb-theme-${theme}`, className].filter(Boolean).join(" ");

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
