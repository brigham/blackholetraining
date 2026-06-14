import crypto from "node:crypto";
import {BigQuery} from "@google-cloud/bigquery";
import type {GameRecord} from "./verify";

const PROJECT = process.env.BQ_PROJECT || "your-gcp-project";
const DATASET = process.env.BQ_DATASET || "black_hole";
const TABLE = process.env.BQ_TABLE || "model_losses";

const bq = new BigQuery({projectId: PROJECT});
const table = bq.dataset(DATASET).table(TABLE);

/** Stable hash of a game, used for dedupe. */
export function gameHash(record: GameRecord): string {
    const canonical = `${record.modelName}|${record.boardRows}|${JSON.stringify(record.moves)}`;
    return crypto.createHash("sha256").update(canonical).digest("hex");
}

/** Hash an IP with a salt so we never store the raw address. */
export function hashIp(ip: string): string {
    const salt = process.env.IP_SALT || "black-hole";
    return crypto.createHash("sha256").update(salt + ip).digest("hex").slice(0, 16);
}

interface StoreArgs {
    record: GameRecord;
    humanScore: number;
    modelScore: number;
    ipHash: string;
}

/**
 * Inserts one verified game. Does a best-effort existence check to skip obvious
 * duplicates; because streaming inserts aren't immediately queryable, the
 * reliable dedupe is `game_hash` at analysis time (GROUP BY game_hash).
 * Returns true if a row was inserted, false if skipped as a duplicate.
 */
export async function storeLoss({record, humanScore, modelScore, ipHash}: StoreArgs): Promise<boolean> {
    const hash = gameHash(record);

    const [existing] = await bq.query({
        query: `SELECT 1 FROM \`${DATASET}.${TABLE}\` WHERE game_hash = @hash LIMIT 1`,
        params: {hash},
    });
    if (existing.length > 0) {
        return false;
    }

    await table.insert({
        game_hash: hash,
        model_name: record.modelName,
        board_rows: record.boardRows,
        sparse_scoring: record.sparseScoring,
        model_player: record.modelPlayer,
        moves: JSON.stringify(record.moves),
        human_score: humanScore,
        model_score: modelScore,
        app_version: record.appVersion ?? null,
        schema_version: record.schemaVersion,
        client_ts: record.clientTs ?? null,
        received_ts: new Date().toISOString(),
        ip_hash: ipHash,
    });

    return true;
}
