import { Board } from "./black_hole_game";

/**
 * The network input encodings used across the project, ported for
 * illustration. Each must match its source exactly (checked against them):
 *  - flat:     black-hole-py's first env (black_hole_world.py): 21 signed ints.
 *  - planes23: black_hole_plane_env.py `_get_obs_v0`.
 *  - planes26: black_hole_plane_env.py `_get_obs_v1`.
 *  - planes28: black-hole-go pkg/blackhole/encode.go `EncodeObsV2` (AlphaVoid).
 * Planes are 6x6, row-major; the triangle's cell (row, col) sits at grid
 * (row, col), so it fills the lower-left half (numpy's tril_indices(6)).
 * Constant planes fill all 36 squares, off-board ones included, as the
 * sources do.
 */
export type EncodingId = "flat" | "planes23" | "planes26" | "planes28";

export interface Plane {
    index: number;
    label: string;
    values: number[];
    /** Same value everywhere (shown as a number). */
    constant?: boolean;
}

export interface PlaneGroup {
    title: string;
    planes: Plane[];
}

export const GRID = 6;

const onBoard = (r: number, c: number) => c <= r;

function plane(fn: (r: number, c: number) => number): number[] {
    const out = new Array<number>(GRID * GRID).fill(0);
    for (let r = 0; r < GRID; r++) for (let c = 0; c <= r; c++) out[r * GRID + c] = fn(r, c);
    return out;
}

const full = (v: number) => new Array<number>(GRID * GRID).fill(v);

function assertSixRows(board: Board) {
    if (board.rows !== GRID) throw new Error("Encodings are defined for the 6-row board only.");
}

/** First env: one signed piece value per cell, in triangle order (row by row from the top). */
export function encodeFlat(board: Board): number[] {
    assertSixRows(board);
    const out: number[] = [];
    for (let r = 0; r < GRID; r++) for (let c = 0; c <= r; c++) out.push(board.at(r, c));
    return out;
}

function onehot(sign: 1 | -1, value: (r: number, c: number) => number, first: number, who: string): Plane[] {
    return Array.from({ length: 10 }, (_, k) => ({
        index: first + k,
        label: `${who} ${k + 1}`,
        values: plane((r, c) => (value(r, c) === sign * (k + 1) ? 1 : 0)),
    }));
}

/** 23 planes (second try). */
export function encodePlanes23(board: Board): PlaneGroup[] {
    assertSixRows(board);
    const v = (r: number, c: number) => board.at(r, c);
    return [
        { title: "Player 1 pieces, one plane per value", planes: onehot(1, v, 0, "P1") },
        { title: "Player 2 pieces, one plane per value", planes: onehot(-1, v, 10, "P2") },
        {
            title: "Masks and side to move",
            planes: [
                { index: 20, label: "empty", values: plane((r, c) => (v(r, c) === 0 ? 1 : 0)) },
                { index: 21, label: "on board", values: plane(() => 1) },
                { index: 22, label: "P1 to move", values: full(board.nextMove() > 0 ? 1 : 0), constant: true },
            ],
        },
    ];
}

/** 26 planes: safe pieces leave the value planes. */
export function encodePlanes26(board: Board): PlaneGroup[] {
    assertSixRows(board);
    const v = (r: number, c: number) => board.at(r, c);
    const open = (r: number, c: number) => (board.isSafe(r, c) ? 0 : v(r, c));
    return [
        { title: "Player 1 exposed pieces, one plane per value", planes: onehot(1, open, 0, "P1") },
        { title: "Player 2 exposed pieces, one plane per value", planes: onehot(-1, open, 10, "P2") },
        {
            title: "Masks and side to move",
            planes: [
                { index: 20, label: "empty", values: plane((r, c) => (v(r, c) === 0 ? 1 : 0)) },
                { index: 21, label: "on board", values: plane(() => 1) },
                { index: 22, label: "P1 to move", values: full(board.nextMove() > 0 ? 1 : 0), constant: true },
            ],
        },
        {
            title: "Safe pieces and banked margin",
            planes: [
                { index: 23, label: "P1 safe", values: plane((r, c) => (board.isSafe(r, c) && v(r, c) > 0 ? 1 : 0)) },
                { index: 24, label: "P2 safe", values: plane((r, c) => (board.isSafe(r, c) && v(r, c) < 0 ? 1 : 0)) },
                { index: 25, label: "banked ÷ 55", values: full(board.lockedInDiff() / 55), constant: true },
            ],
        },
    ];
}

/** 28 planes (AlphaVoid): everything from the mover's point of view. */
export function encodePlanes28(board: Board): PlaneGroup[] {
    assertSixRows(board);
    const sign: 1 | -1 = board.nextMove() > 0 ? 1 : -1;
    const next = Math.abs(board.nextMove());
    const mv = (r: number, c: number) => sign * board.at(r, c); // mover's pieces positive
    const open = (r: number, c: number) => (board.isSafe(r, c) ? 0 : mv(r, c));
    return [
        { title: "Mover's exposed pieces, one plane per value", planes: onehot(1, open, 0, "mover") },
        { title: "Opponent's exposed pieces, one plane per value", planes: onehot(-1, open, 10, "opp.") },
        {
            title: "Masks, seat and next piece",
            planes: [
                { index: 20, label: "empty", values: plane((r, c) => (mv(r, c) === 0 ? 1 : 0)) },
                { index: 21, label: "on board", values: plane(() => 1) },
                { index: 22, label: "mover is P1", values: full(sign > 0 ? 1 : 0), constant: true },
                { index: 23, label: "next piece ÷ 10", values: full(next / 10), constant: true },
            ],
        },
        {
            title: "Safe pieces, exposed values and banked margin",
            planes: [
                { index: 24, label: "mover safe", values: plane((r, c) => (board.isSafe(r, c) && mv(r, c) > 0 ? 1 : 0)) },
                { index: 25, label: "opp. safe", values: plane((r, c) => (board.isSafe(r, c) && mv(r, c) < 0 ? 1 : 0)) },
                { index: 26, label: "exposed value ÷ 10", values: plane((r, c) => open(r, c) / 10) },
                { index: 27, label: "mover banked ÷ 55", values: full((sign * board.lockedInDiff()) / 55), constant: true },
            ],
        },
    ];
}

/** All planes of an encoding, flattened in index order (for checks against the sources). */
export function flattenPlanes(groups: PlaneGroup[]): number[][] {
    return groups.flatMap((g) => g.planes).sort((a, b) => a.index - b.index).map((p) => p.values);
}

export { onBoard };
