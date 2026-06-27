import { Board } from "./black_hole_game";

/**
 * Geometry + symmetry for the triangular Black Hole board.
 *
 * Two coordinate systems:
 *  - (row, col): storage coords. row in [0, rows-1], col in [0, row].
 *  - (i, j, k):  barycentric coords on the triangle, with i + j + k = rows - 1.
 *    The three corners are the cells where two of {i,j,k} are zero. The D3
 *    symmetry group (3 rotations + 3 reflections) acts by permuting (i, j, k),
 *    which is why transpositions map cleanly onto an EQUILATERAL lattice — and
 *    why the renderer must place cells on a true equilateral lattice (vertical
 *    pitch = horizontal pitch * sin60) rather than the game's square-ish flexbox.
 *
 * Ported from black-hole-py/.../wrappers/augmentation_wrapper.py.
 */

export interface Point {
    x: number;
    y: number;
}

export interface Ijk {
    i: number;
    j: number;
    k: number;
}

export function rowColToIjk(row: number, col: number, rows: number): Ijk {
    return { i: rows - 1 - row, j: row - col, k: col };
}

export function ijkToRowCol(ijk: Ijk, rows: number): { row: number; col: number } {
    return { row: rows - 1 - ijk.i, col: ijk.k };
}

/** The six symmetries of the triangle, as permutations of (i, j, k). */
export type SymmetryName =
    | "identity"
    | "rotate120"
    | "rotate240"
    | "flipI"
    | "flipJ"
    | "flipK";

const IJK_PERMUTATIONS: Record<SymmetryName, (ijk: Ijk) => Ijk> = {
    identity: ({ i, j, k }) => ({ i, j, k }),
    // 120 deg rotation: (i, j, k) -> (k, i, j).
    rotate120: ({ i, j, k }) => ({ i: k, j: i, k: j }),
    // 240 deg rotation (inverse of rotate120): (i, j, k) -> (j, k, i).
    rotate240: ({ i, j, k }) => ({ i: j, j: k, k: i }),
    // Reflections, each fixing one barycentric axis (and thus one corner).
    flipI: ({ i, j, k }) => ({ i, j: k, k: j }), // fixes the i-corner (top vertex)
    flipJ: ({ i, j, k }) => ({ i: k, j, k: i }), // fixes the j-corner
    flipK: ({ i, j, k }) => ({ i: j, j: i, k }), // fixes the k-corner
};

/**
 * Maps a source (row, col) to its image under `name`. The transform permutes
 * barycentric coordinates, so the image is always another valid board cell.
 */
export function transformCell(
    row: number,
    col: number,
    rows: number,
    name: SymmetryName,
): { row: number; col: number } {
    return ijkToRowCol(IJK_PERMUTATIONS[name](rowColToIjk(row, col, rows)), rows);
}

/**
 * Returns a new Board with every piece moved to its image under `name`. Filled
 * count and scoring mode are preserved; the result is the transposed position.
 */
export function transformBoard(board: Board, name: SymmetryName): Board {
    const rows = board.rows;
    const cells: number[][] = [];
    for (let r = 0; r < rows; r++) {
        cells.push(new Array(r + 1).fill(0));
    }
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c <= r; c++) {
            const v = board.at(r, c);
            if (v === 0) continue;
            const dst = transformCell(r, c, rows, name);
            cells[dst.row][dst.col] = v;
        }
    }
    return new Board(rows, cells, board.filled, board.sparseScoring);
}

/** Layout parameters for the equilateral lattice (in SVG user units). */
export interface LayoutOptions {
    /** Center-to-center distance between adjacent cells. Default 68. */
    pitch?: number;
    /** Cell (circle) radius. Default 30. */
    radius?: number;
    /** Padding around the triangle's bounding box. Default = radius. */
    padding?: number;
}

const SIN60 = Math.sqrt(3) / 2;

export interface ResolvedLayout {
    pitch: number;
    radius: number;
    padding: number;
    width: number;
    height: number;
    centroid: Point;
    /** Center position of every cell, indexed [row][col]. */
    cell(row: number, col: number): Point;
}

/**
 * Computes cell centers on a true equilateral lattice. Each row is centered, so
 * col ranges symmetrically about x = 0 before the bounding-box offset is added.
 * Vertical pitch is `pitch * sin60` to make the triangle equilateral, which is
 * what lets a 120 deg rotation / axis flip land cells exactly on their images.
 */
export function resolveLayout(rows: number, options: LayoutOptions = {}): ResolvedLayout {
    const pitch = options.pitch ?? 68;
    const radius = options.radius ?? 30;
    const padding = options.padding ?? radius;
    const vPitch = pitch * SIN60;

    // Raw (un-offset) center: x centered per row, y growing downward.
    const raw = (row: number, col: number): Point => ({
        x: (col - row / 2) * pitch,
        y: row * vPitch,
    });

    // Bounding box of raw centers (extreme cols live in the bottom row).
    const lastRow = rows - 1;
    const minX = raw(lastRow, 0).x;
    const maxX = raw(lastRow, lastRow).x;
    const offsetX = padding - minX + radius;
    const offsetY = padding + radius;

    const width = maxX - minX + 2 * (radius + padding);
    const height = lastRow * vPitch + 2 * (radius + padding);

    const cell = (row: number, col: number): Point => {
        const p = raw(row, col);
        return { x: p.x + offsetX, y: p.y + offsetY };
    };

    // Centroid = mean of all cell centers (the rotation/reflection fixed point).
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c <= r; c++) {
            const p = cell(r, c);
            sx += p.x;
            sy += p.y;
            n++;
        }
    }

    return {
        pitch,
        radius,
        padding,
        width,
        height,
        centroid: { x: sx / n, y: sy / n },
        cell,
    };
}

/**
 * The 2D linear part [a, b, c, d] of a symmetry, to be applied about the
 * centroid (e.g. as an SVG/CSS matrix). Rotations rotate about the centroid;
 * reflections mirror across the median line through the fixed corner. Screen y
 * points down, so a "120 deg CCW" mathematical rotation reads as clockwise.
 */
export function symmetryMatrix(name: SymmetryName): [number, number, number, number] {
    const rot = (deg: number): [number, number, number, number] => {
        const a = (deg * Math.PI) / 180;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        return [cos, sin, -sin, cos];
    };
    // Reflection across a line at angle θ (from +x axis): rotate(2θ) * scaleY(-1)
    // collapses to [cos2θ, sin2θ, sin2θ, -cos2θ].
    const reflect = (deg: number): [number, number, number, number] => {
        const a = (2 * deg * Math.PI) / 180;
        return [Math.cos(a), Math.sin(a), Math.sin(a), -Math.cos(a)];
    };
    // Angles are derived to match the (i,j,k) permutation on a screen-y-down
    // equilateral lattice (verified against transformCell). The ijk "rotate120"
    // reads as a clockwise (-120 deg) turn on screen.
    switch (name) {
        case "identity":
            return [1, 0, 0, 1];
        case "rotate120":
            return rot(-120);
        case "rotate240":
            return rot(120);
        // flipI mirrors across the vertical median through the top vertex.
        case "flipI":
            return reflect(90);
        case "flipJ":
            return reflect(-30);
        case "flipK":
            return reflect(30);
    }
}
