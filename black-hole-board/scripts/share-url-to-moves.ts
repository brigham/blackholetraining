#!/usr/bin/env node
/**
 * Convert a black-hole-ts share link into moves for black-hole-board.
 *
 *   npm run share-to-moves -- 'https://playblackhole.com/#/replay/1.6.0b4'
 *   → {"rows":6,"moves":[[0,0],[4,1],[2,1]]}
 *
 * Accepts a full URL, a "#/replay/…" or "#/puzzle/…" hash, or the bare
 * "1.<rows>.<moves>" payload; pass several to get one line each. Rebuild the
 * position with:
 *
 *   const board = moves.reduce((b, [r, c]) => b.play(r, c), new Board(rows));
 *
 * Payload format (black-hole-ts/src/shareLinks.ts): "1.<rows>.<cells>", where
 * each move is one base-36 digit giving the cell's row-major index
 * (row * (row + 1) / 2 + col). Moves are replayed through Board so an illegal
 * link fails here instead of in the illustration.
 */
import { Board } from "../src/black_hole_game.ts";

export interface SharedGame {
    rows: number;
    moves: [row: number, col: number][];
}

export function parseShareLink(input: string): SharedGame {
    const match = /(?:^|[/#])(1\.[56]\.[0-9a-z]*)\/?$/i.exec(input.trim());
    if (!match) throw new Error(`Not a Black Hole share link: ${input}`);
    const payload = match[1].toLowerCase();
    const rows = Number(payload[2]);
    let board = new Board(rows);
    const moves: SharedGame["moves"] = [];
    for (const char of payload.slice(4)) {
        const index = parseInt(char, 36);
        if (index >= board.cellCount) throw new Error(`Cell "${char}" is off a ${rows}-row board: ${input}`);
        const row = Math.floor((Math.sqrt(8 * index + 1) - 1) / 2);
        const col = index - (row * (row + 1)) / 2;
        try {
            board = board.play(row, col);
        } catch (error) {
            const why = error instanceof Error ? error.name : "illegal move";
            throw new Error(`Move ${moves.length + 1} (${row},${col}) is illegal (${why}): ${input}`);
        }
        moves.push([row, col]);
    }
    return { rows, moves };
}

const args = process.argv.slice(2);
if (args.length === 0) {
    console.error("usage: share-url-to-moves <share-url|payload>...");
    process.exit(2);
}
let failed = false;
for (const arg of args) {
    try {
        console.log(JSON.stringify(parseShareLink(arg)));
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        failed = true;
    }
}
process.exit(failed ? 1 : 0);
