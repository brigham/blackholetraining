import {Board} from "./black_hole_game";
import {getModel} from "./models";
import {runInference} from "./inference";

/** Mirrors GameRecord in src/telemetry.ts. */
export interface GameRecord {
    schemaVersion: number;
    boardRows: number;
    sparseScoring: boolean;
    modelId: string;
    modelName?: string;
    modelPlayer: 1 | 2;
    moves: [number, number][];
    scores: { player1: number; player2: number };
    appVersion?: string;
    clientTs?: string;
}

export type VerifyResult =
    | { ok: true; humanScore: number; modelScore: number; board: Board }
    | { ok: false; reason: string };

const MAX_ROWS = 8;

function isInt(n: unknown): n is number {
    return typeof n === "number" && Number.isInteger(n);
}

/** Validates the basic shape of an untrusted request body. */
export function validateShape(body: unknown): GameRecord | { error: string } {
    if (typeof body !== "object" || body === null) {
        return {error: "body must be an object"};
    }
    const r = body as Record<string, unknown>;

    if (!isInt(r.boardRows) || (r.boardRows as number) < 1 || (r.boardRows as number) > MAX_ROWS) {
        return {error: "invalid boardRows"};
    }
    if (r.modelPlayer !== 1 && r.modelPlayer !== 2) {
        return {error: "invalid modelPlayer"};
    }
    const requestedModel = typeof r.modelId === "string"
        ? r.modelId
        : typeof r.modelName === "string"
            ? r.modelName
            : undefined;
    const model = requestedModel ? getModel(requestedModel) : undefined;
    if (!model) {
        return {error: "unknown modelName"};
    }
    if (typeof r.sparseScoring !== "boolean") {
        return {error: "invalid sparseScoring"};
    }
    if (!Array.isArray(r.moves)) {
        return {error: "moves must be an array"};
    }
    const rows = r.boardRows as number;
    const cellCount = (rows * (rows + 1)) / 2;
    if (r.moves.length !== cellCount - 1) {
        return {error: `moves must have length ${cellCount - 1}`};
    }
    for (const m of r.moves) {
        if (!Array.isArray(m) || m.length !== 2 || !isInt(m[0]) || !isInt(m[1])) {
            return {error: "each move must be [row, col] integers"};
        }
    }

    return {
        schemaVersion: isInt(r.schemaVersion) ? (r.schemaVersion as number) : 0,
        boardRows: rows,
        sparseScoring: r.sparseScoring as boolean,
        modelId: model.id,
        modelName: typeof r.modelName === "string" ? r.modelName : model.label,
        modelPlayer: r.modelPlayer as 1 | 2,
        moves: r.moves as [number, number][],
        scores: {player1: 0, player2: 0},
        appVersion: typeof r.appVersion === "string" ? r.appVersion : undefined,
        clientTs: typeof r.clientTs === "string" ? r.clientTs : undefined,
    };
}

/**
 * Replays the recorded game move-by-move. On every turn the model controlled,
 * the recorded move must equal the model's argmax choice. Human moves only need
 * to be legal. The model must end up losing. This makes fabricated "losses"
 * nearly impossible: a fake win would have to be a real line the model walks into.
 */
export async function verifyGame(record: GameRecord): Promise<VerifyResult> {
    const model = getModel(record.modelId);
    if (!model) {
        return {ok: false, reason: "unknown modelName"};
    }

    let board = new Board(record.boardRows, undefined, 0, record.sparseScoring);

    for (let k = 0; k < record.moves.length; k++) {
        const [row, col] = record.moves[k];
        const isModelTurn =
            (record.modelPlayer === 1 && board.nextMove() > 0) ||
            (record.modelPlayer === 2 && board.nextMove() < 0);

        if (isModelTurn) {
            const expected = await runInference(board, model);
            if (!expected || expected[0] !== row || expected[1] !== col) {
                return {
                    ok: false,
                    reason: `model move ${k} mismatch: got [${row},${col}], expected ${expected ? `[${expected}]` : "null"}`,
                };
            }
        }

        try {
            board = board.play(row, col);
        } catch (e) {
            return {ok: false, reason: `illegal move ${k} [${row},${col}]: ${(e as Error).name}`};
        }
    }

    if (!board.isGameOver()) {
        return {ok: false, reason: "game not complete after replay"};
    }

    const {player1, player2} = board.scores();
    const modelScore = record.modelPlayer === 1 ? player1 : player2;
    const humanScore = record.modelPlayer === 1 ? player2 : player1;

    if (humanScore <= modelScore) {
        return {ok: false, reason: "model did not lose" };
    }

    return {ok: true, humanScore, modelScore, board};
}
