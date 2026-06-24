import {createInterface} from "node:readline";
import {once} from "node:events";
import {createWriteStream, WriteStream} from "node:fs";
import path from "node:path";
import {spawn, type ChildProcessWithoutNullStreams} from "node:child_process";
import {BigQuery} from "@google-cloud/bigquery";
import {Board} from "./black_hole_game";

type Player = 1 | 2;
type Move = [number, number];

interface LossRow {
    gameHash: string;
    modelName: string;
    boardRows: number;
    sparseScoring: boolean;
    modelPlayer: Player;
    moves: Move[];
    humanScore: number;
    modelScore: number;
    appVersion?: string;
    schemaVersion: number;
    clientTs?: string;
    receivedTs?: string;
}

interface ModelTurn {
    moveNumber: number;
    ply: number;
    prefix: Move[];
    prefixIndices: number[];
    modelMove: Move;
    modelMoveIndex: number;
    cells: number[];
}

interface SolverMoveScore {
    move: number;
    score: number;
}

interface SolverResponse {
    id: number;
    ply: number;
    nextMove: number;
    bestMove: number;
    score: number;
    moves: SolverMoveScore[];
    nodes: number;
    elapsedMillis: number;
    error?: string;
}

interface AnalyzedTurn {
    moveNumber: number;
    ply: number;
    prefix: Move[];
    prefixIndices: number[];
    cells: number[];
    modelMove: Move;
    modelMoveIndex: number;
    bestMoveIndex: number;
    bestMove: Move;
    bestScore: number;
    modelMoveScore: number;
    bestScoreForModel: number;
    modelMoveScoreForModel: number;
    regret: number;
    outcomeDrop: boolean;
    exactMoves: Array<SolverMoveScore & {scoreForModel: number}>;
    solverNodes: number;
    solverElapsedMillis: number;
}

interface BlunderResult {
    gameHash: string;
    modelName: string;
    modelPlayer: Player;
    boardRows: number;
    sparseScoring: boolean;
    humanScore: number;
    modelScore: number;
    appVersion?: string;
    schemaVersion: number;
    clientTs?: string;
    receivedTs?: string;
    classification: "outcome_blunder" | "regret_blunder" | "no_blunder_found" | "skipped";
    reason?: string;
    blunder?: AnalyzedTurn;
    trainingPosition?: {
        cells: number[];
        prefix: Move[];
        prefixIndices: number[];
        sideToMove: Player;
        modelPlayer: Player;
    };
}

interface Options {
    limit: number;
    modelName?: string;
    gameHash?: string;
    since?: string;
    out?: string;
    goDir: string;
    minRegret: number;
    project: string;
    dataset: string;
    table: string;
}

const DEFAULT_PROJECT = process.env.BQ_PROJECT || "your-gcp-project";
const DEFAULT_DATASET = process.env.BQ_DATASET || "black_hole";
const DEFAULT_TABLE = process.env.BQ_TABLE || "model_losses";
const DEFAULT_GO_DIR = process.env.BLACK_HOLE_GO_DIR || path.resolve(__dirname, "..", "..", "..", "black-hole-go");

function usage(): string {
    return [
        "Usage: npm run blunders -- [options]",
        "",
        "Options:",
        "  --limit N              Max deduped loss rows to analyze (default 25)",
        "  --model NAME           Only analyze one model_name",
        "  --game-hash HASH       Only analyze one game_hash",
        "  --since ISO            Only rows received at or after this timestamp",
        "  --out PATH             Write JSONL results to PATH instead of stdout",
        "  --go-dir PATH          black-hole-go checkout (default ../black-hole-go)",
        "  --min-regret N         Minimum exact-score regret for fallback blunders (default 1)",
        "",
        "Solver env:",
        "  TT_BITS, SOLVER_TT_SHARDS, and SOLVER_TT are passed through to the Go evaluator.",
    ].join("\n");
}

function parseArgs(argv: string[]): Options {
    const options: Options = {
        limit: 25,
        goDir: DEFAULT_GO_DIR,
        minRegret: 1,
        project: DEFAULT_PROJECT,
        dataset: DEFAULT_DATASET,
        table: DEFAULT_TABLE,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = () => {
            const value = argv[++i];
            if (!value) throw new Error(`missing value for ${arg}`);
            return value;
        };

        switch (arg) {
            case "--help":
            case "-h":
                console.log(usage());
                process.exit(0);
            case "--limit":
                options.limit = Number(next());
                break;
            case "--model":
                options.modelName = next();
                break;
            case "--game-hash":
                options.gameHash = next();
                break;
            case "--since":
                options.since = next();
                break;
            case "--out":
                options.out = next();
                break;
            case "--go-dir":
                options.goDir = path.resolve(next());
                break;
            case "--min-regret":
                options.minRegret = Number(next());
                break;
            default:
                throw new Error(`unknown option: ${arg}`);
        }
    }

    if (!Number.isInteger(options.limit) || options.limit < 1) {
        throw new Error("--limit must be a positive integer");
    }
    if (!Number.isFinite(options.minRegret) || options.minRegret < 0) {
        throw new Error("--min-regret must be a non-negative number");
    }
    return options;
}

function assertIdentifier(name: string, label: string): void {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new Error(`invalid ${label}: ${name}`);
    }
}

function intValue(value: unknown): number {
    if (typeof value === "number") return value;
    if (typeof value === "string") return Number(value);
    if (typeof value === "object" && value !== null && "value" in value) {
        return Number((value as {value: string}).value);
    }
    return Number(value);
}

function stringValue(value: unknown): string | undefined {
    if (value === null || value === undefined) return undefined;
    if (typeof value === "string") return value;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "object" && "value" in value) {
        return String((value as {value: unknown}).value);
    }
    return String(value);
}

function parseMoves(raw: unknown): Move[] {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) {
        throw new Error("moves is not an array");
    }
    return parsed.map((move, i): Move => {
        if (!Array.isArray(move) || move.length !== 2) {
            throw new Error(`move ${i} is not [row,col]`);
        }
        const row = Number(move[0]);
        const col = Number(move[1]);
        if (!Number.isInteger(row) || !Number.isInteger(col)) {
            throw new Error(`move ${i} has non-integer coordinates`);
        }
        return [row, col];
    });
}

async function fetchLossRows(options: Options): Promise<LossRow[]> {
    assertIdentifier(options.dataset, "dataset");
    assertIdentifier(options.table, "table");

    const filters = ["1=1"];
    const params: Record<string, unknown> = {limit: options.limit};
    if (options.modelName) {
        filters.push("model_name = @modelName");
        params.modelName = options.modelName;
    }
    if (options.gameHash) {
        filters.push("game_hash = @gameHash");
        params.gameHash = options.gameHash;
    }
    if (options.since) {
        filters.push("received_ts >= TIMESTAMP(@since)");
        params.since = options.since;
    }

    const bq = new BigQuery({projectId: options.project});
    const [rows] = await bq.query({
        query: `
            SELECT * EXCEPT(rn)
            FROM (
                SELECT
                    *,
                    ROW_NUMBER() OVER (PARTITION BY game_hash ORDER BY received_ts DESC) AS rn
                FROM \`${options.project}.${options.dataset}.${options.table}\`
                WHERE ${filters.join(" AND ")}
            )
            WHERE rn = 1
            ORDER BY received_ts DESC
            LIMIT @limit
        `,
        params,
    });

    return rows.map((row: Record<string, unknown>): LossRow => ({
        gameHash: String(row.game_hash),
        modelName: String(row.model_name),
        boardRows: intValue(row.board_rows),
        sparseScoring: Boolean(row.sparse_scoring),
        modelPlayer: intValue(row.model_player) as Player,
        moves: parseMoves(row.moves),
        humanScore: intValue(row.human_score),
        modelScore: intValue(row.model_score),
        appVersion: stringValue(row.app_version),
        schemaVersion: intValue(row.schema_version),
        clientTs: stringValue(row.client_ts),
        receivedTs: stringValue(row.received_ts),
    }));
}

function moveToIndex([row, col]: Move): number {
    return (row * (row + 1)) / 2 + col;
}

function indexToMove(idx: number): Move {
    let row = 0;
    while (((row + 1) * (row + 2)) / 2 <= idx) row++;
    return [row, idx - (row * (row + 1)) / 2];
}

function boardCells(board: Board): number[] {
    const cells: number[] = [];
    for (let row = 0; row < board.rows; row++) {
        for (let col = 0; col <= row; col++) {
            cells.push(board.at(row, col));
        }
    }
    return cells;
}

function modelTurns(row: LossRow): ModelTurn[] {
    let board = new Board(row.boardRows, undefined, 0, row.sparseScoring);
    const turns: ModelTurn[] = [];
    const prefix: Move[] = [];
    const prefixIndices: number[] = [];

    for (let i = 0; i < row.moves.length; i++) {
        const move = row.moves[i];
        const isModelTurn =
            (row.modelPlayer === 1 && board.nextMove() > 0) ||
            (row.modelPlayer === 2 && board.nextMove() < 0);

        if (isModelTurn) {
            turns.push({
                moveNumber: i,
                ply: board.filled,
                prefix: [...prefix],
                prefixIndices: [...prefixIndices],
                modelMove: move,
                modelMoveIndex: moveToIndex(move),
                cells: boardCells(board),
            });
        }

        board = board.play(move[0], move[1]);
        prefix.push(move);
        prefixIndices.push(moveToIndex(move));
    }
    return turns;
}

function scoreForPlayer(score: number, player: Player): number {
    return player === 1 ? score : -score;
}

function sideToMove(nextMove: number): Player {
    return nextMove > 0 ? 1 : 2;
}

function bestMoveForSide(moves: SolverMoveScore[], player: Player): SolverMoveScore {
    if (moves.length === 0) {
        throw new Error("solver returned no legal moves");
    }
    return moves.reduce((best, move) => {
        const bestPerspective = scoreForPlayer(best.score, player);
        const movePerspective = scoreForPlayer(move.score, player);
        return movePerspective > bestPerspective ? move : best;
    });
}

function analyzeTurn(turn: ModelTurn, solver: SolverResponse, modelPlayer: Player): AnalyzedTurn {
    if (solver.error) {
        throw new Error(solver.error);
    }

    const movingPlayer = sideToMove(solver.nextMove);
    if (movingPlayer !== modelPlayer) {
        throw new Error(`solver side-to-move ${movingPlayer} does not match model player ${modelPlayer}`);
    }

    const played = solver.moves.find(m => m.move === turn.modelMoveIndex);
    if (!played) {
        throw new Error(`model move ${turn.modelMoveIndex} was not legal according to solver`);
    }
    const best = bestMoveForSide(solver.moves, modelPlayer);
    const bestScoreForModel = scoreForPlayer(best.score, modelPlayer);
    const modelMoveScoreForModel = scoreForPlayer(played.score, modelPlayer);

    return {
        ...turn,
        bestMoveIndex: best.move,
        bestMove: indexToMove(best.move),
        bestScore: best.score,
        modelMoveScore: played.score,
        bestScoreForModel,
        modelMoveScoreForModel,
        regret: bestScoreForModel - modelMoveScoreForModel,
        outcomeDrop: bestScoreForModel >= 0 && modelMoveScoreForModel < 0,
        exactMoves: solver.moves.map(m => ({...m, scoreForModel: scoreForPlayer(m.score, modelPlayer)})),
        solverNodes: solver.nodes,
        solverElapsedMillis: solver.elapsedMillis,
    };
}

class SolverProcess {
    private child?: ChildProcessWithoutNullStreams;
    private nextId = 1;
    private pending = new Map<number, {resolve: (r: SolverResponse) => void; reject: (e: Error) => void}>();

    constructor(private readonly goDir: string) {}

    async start(): Promise<void> {
        this.child = spawn("go", ["run", "./cmd/evaluate_position"], {
            cwd: this.goDir,
            env: process.env,
            stdio: ["pipe", "pipe", "pipe"],
        });

        this.child.stderr.on("data", chunk => process.stderr.write(`[solver] ${chunk}`));
        this.child.on("exit", (code, signal) => {
            const err = new Error(`solver exited with ${signal ?? code}`);
            for (const pending of this.pending.values()) pending.reject(err);
            this.pending.clear();
        });

        const lines = createInterface({input: this.child.stdout});
        lines.on("line", line => {
            let response: SolverResponse;
            try {
                response = JSON.parse(line) as SolverResponse;
            } catch (e) {
                console.error(`[solver] invalid JSON: ${line}`);
                return;
            }
            const pending = this.pending.get(response.id);
            if (!pending) {
                console.error(`[solver] unexpected response id ${response.id}`);
                return;
            }
            this.pending.delete(response.id);
            pending.resolve(response);
        });
    }

    async evaluate(prefixIndices: number[]): Promise<SolverResponse> {
        if (!this.child) throw new Error("solver is not started");
        const id = this.nextId++;
        const payload = JSON.stringify({id, moves: prefixIndices});
        const promise = new Promise<SolverResponse>((resolve, reject) => {
            this.pending.set(id, {resolve, reject});
        });
        if (!this.child.stdin.write(payload + "\n")) {
            await once(this.child.stdin, "drain");
        }
        return promise;
    }

    async stop(): Promise<void> {
        if (!this.child) return;
        this.child.stdin.end();
        await once(this.child, "exit").catch(() => undefined);
    }
}

async function analyzeLoss(row: LossRow, solver: SolverProcess, minRegret: number): Promise<BlunderResult> {
    if (row.boardRows !== 6) {
        return {...baseResult(row), classification: "skipped", reason: "black-hole-go solver supports only 6-row boards"};
    }
    if (row.modelPlayer !== 1 && row.modelPlayer !== 2) {
        return {...baseResult(row), classification: "skipped", reason: "invalid model_player"};
    }

    let turns: ModelTurn[];
    try {
        turns = modelTurns(row);
    } catch (e) {
        return {...baseResult(row), classification: "skipped", reason: `could not replay row: ${(e as Error).message}`};
    }

    const fallback: AnalyzedTurn[] = [];
    for (const turn of [...turns].reverse()) {
        const response = await solver.evaluate(turn.prefixIndices);
        const analyzed = analyzeTurn(turn, response, row.modelPlayer);
        if (analyzed.outcomeDrop) {
            return withBlunder(row, "outcome_blunder", analyzed);
        }
        if (analyzed.regret >= minRegret) {
            fallback.push(analyzed);
        }
    }

    if (fallback.length > 0) {
        return withBlunder(row, "regret_blunder", fallback[0]);
    }
    return {...baseResult(row), classification: "no_blunder_found"};
}

function baseResult(row: LossRow): Omit<BlunderResult, "classification"> {
    return {
        gameHash: row.gameHash,
        modelName: row.modelName,
        modelPlayer: row.modelPlayer,
        boardRows: row.boardRows,
        sparseScoring: row.sparseScoring,
        humanScore: row.humanScore,
        modelScore: row.modelScore,
        appVersion: row.appVersion,
        schemaVersion: row.schemaVersion,
        clientTs: row.clientTs,
        receivedTs: row.receivedTs,
    };
}

function withBlunder(
    row: LossRow,
    classification: "outcome_blunder" | "regret_blunder",
    blunder: AnalyzedTurn,
): BlunderResult {
    return {
        ...baseResult(row),
        classification,
        blunder,
        trainingPosition: {
            cells: blunder.cells,
            prefix: blunder.prefix,
            prefixIndices: blunder.prefixIndices,
            sideToMove: row.modelPlayer,
            modelPlayer: row.modelPlayer,
        },
    };
}

async function writeJsonl(stream: NodeJS.WritableStream, value: unknown): Promise<void> {
    if (!stream.write(JSON.stringify(value) + "\n")) {
        await once(stream, "drain");
    }
}

async function main(): Promise<void> {
    const options = parseArgs(process.argv.slice(2));
    const rows = await fetchLossRows(options);
    console.error(`Fetched ${rows.length} deduped loss row(s) from ${options.project}.${options.dataset}.${options.table}`);

    const solver = new SolverProcess(options.goDir);
    await solver.start();

    const out: NodeJS.WritableStream | WriteStream = options.out ? createWriteStream(options.out) : process.stdout;
    try {
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            console.error(`Analyzing ${i + 1}/${rows.length}: ${row.gameHash} (${row.modelName})`);
            const result = await analyzeLoss(row, solver, options.minRegret);
            await writeJsonl(out, result);
        }
    } finally {
        if (options.out && out instanceof WriteStream) {
            out.end();
            await once(out, "finish");
        }
        await solver.stop();
    }
}

if (require.main === module) {
    main().catch(err => {
        console.error(err);
        process.exit(1);
    });
}
