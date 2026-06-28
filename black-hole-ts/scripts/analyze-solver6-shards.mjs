#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import path from 'node:path';

const DEFAULT_INPUT = 'artifacts/solver6_book.jsonl';
const DEFAULT_RESULTS = 'artifacts/solver6_results';
const SLICE_LENGTH = 3;
const BUCKET_COUNT = 16 ** SLICE_LENGTH;

function usage() {
  console.log(`Usage:
  node scripts/analyze-solver6-shards.mjs [--input <file>] [--results <dir>]

Ranks every contiguous 3-character slice of the 16-character book hash by
shard balance. The base JSONL book is loaded first; entries in task_*.json files
are then merged with the same first-entry-wins deduplication as the splitter.

Defaults:
  --input ${DEFAULT_INPUT}
  --results ${DEFAULT_RESULTS}
`);
}

function parseArgs(argv) {
  const options = { input: DEFAULT_INPUT, results: DEFAULT_RESULTS };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (arg !== '--input' && arg !== '--results') {
      throw new Error(`unknown argument: ${arg}`);
    }
    const value = argv[++i];
    if (!value) throw new Error(`missing value for ${arg}`);
    if (arg === '--input') options.input = value;
    else options.results = value;
  }
  return options;
}

function validateHash(entry, where) {
  if (typeof entry?.hash !== 'string' || !/^[0-9a-f]{16}$/i.test(entry.hash)) {
    throw new Error(`${where}: expected a 16-character hex hash`);
  }
  return entry.hash.toLowerCase();
}

async function loadEntries(input, results) {
  const entries = [];
  const seen = new Set();

  function add(entry, line, where) {
    const hash = validateHash(entry, where);
    if (seen.has(hash)) return;
    seen.add(hash);
    entries.push({ hash, bytes: Buffer.byteLength(`${line}\n`) });
  }

  const reader = createInterface({
    input: createReadStream(path.resolve(input), { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  let lineNumber = 0;
  for await (const line of reader) {
    lineNumber += 1;
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch (error) {
      throw new Error(`line ${lineNumber}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    add(entry, line, `line ${lineNumber}`);
  }

  const resultsDir = path.resolve(results);
  const resultsStat = await stat(resultsDir).catch(() => null);
  if (!resultsStat) return entries;
  if (!resultsStat.isDirectory()) throw new Error(`results path is not a directory: ${results}`);

  const files = (await readdir(resultsDir))
    .filter((name) => name.startsWith('task_') && name.endsWith('.json'))
    .sort();
  for (const name of files) {
    let result;
    try {
      result = JSON.parse(await readFile(path.join(resultsDir, name), 'utf8'));
    } catch (error) {
      throw new Error(`${name}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!Array.isArray(result?.entries)) throw new Error(`${name}: missing "entries" array`);
    result.entries.forEach((entry, index) => {
      const line = JSON.stringify(entry);
      add(entry, line, `${name} entry ${index}`);
    });
  }
  return entries;
}

function distribution(values) {
  const total = values.reduce((sum, value) => sum + value, 0);
  const mean = total / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  const sorted = values.toSorted((a, b) => a - b);
  return {
    occupied: values.filter((value) => value > 0).length,
    cv: Math.sqrt(variance) / mean,
    p95: sorted[Math.floor(0.95 * (sorted.length - 1))],
    max: sorted.at(-1),
  };
}

function analyze(entries, offset) {
  const entryCounts = Array(BUCKET_COUNT).fill(0);
  const byteCounts = Array(BUCKET_COUNT).fill(0);
  for (const entry of entries) {
    const bucket = Number.parseInt(entry.hash.slice(offset, offset + SLICE_LENGTH), 16);
    entryCounts[bucket] += 1;
    byteCounts[bucket] += entry.bytes;
  }
  return {
    offset,
    slice: `[${offset}:${offset + SLICE_LENGTH}]`,
    entries: distribution(entryCounts),
    bytes: distribution(byteCounts),
  };
}

function formatRows(rows) {
  return rows.map((row, rank) => ({
    rank: rank + 1,
    slice: row.slice,
    occupied: row.entries.occupied,
    empty: BUCKET_COUNT - row.entries.occupied,
    entryCV: row.entries.cv.toFixed(4),
    byteCV: row.bytes.cv.toFixed(4),
    p95Entries: row.entries.p95,
    maxEntries: row.entries.max,
    maxKiB: (row.bytes.max / 1024).toFixed(1),
  }));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const entries = await loadEntries(options.input, options.results);
  if (entries.length === 0) throw new Error('no book entries found');

  const rows = [];
  for (let offset = 0; offset <= 16 - SLICE_LENGTH; offset += 1) {
    rows.push(analyze(entries, offset));
  }
  rows.sort((a, b) => a.entries.cv - b.entries.cv || a.bytes.cv - b.bytes.cv || a.offset - b.offset);

  const totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  console.log(`Analyzed ${entries.length} unique entries (${(totalBytes / 1024 / 1024).toFixed(1)} MiB) across ${BUCKET_COUNT} possible shards.`);
  console.table(formatRows(rows));
  console.log(`Best entry-count balance: ${rows[0].slice} (CV ${rows[0].entries.cv.toFixed(4)}, max ${rows[0].entries.max} entries).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
