#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_INPUT = 'artifacts/solver6_book.jsonl';
const DEFAULT_RESULTS = 'artifacts/solver6_results';
const DEFAULT_OUTPUT = 'public/books/solver6';
const DEFAULT_PREFIX_LENGTH = 3;

function usage() {
  console.log(`Usage:
  node scripts/split-solver6-book.mjs [--input <file>] [--results <dir>] [--out <dir>] [--prefix-length <n>] [--force]

The base book (--input) is complete through ply 4. The ply-5 layer is merged in
from the per-task JSON files (task_*.json) under --results, each produced by
black-hole-go/cmd/solve_v4. The merge is partial: only the ply-5 positions whose
task files have been downloaded are included.

Defaults:
  --input ${DEFAULT_INPUT}
  --results ${DEFAULT_RESULTS}
  --out ${DEFAULT_OUTPUT}
  --prefix-length ${DEFAULT_PREFIX_LENGTH}
`);
}

function parseArgs(argv) {
  const options = {
    input: DEFAULT_INPUT,
    results: DEFAULT_RESULTS,
    out: DEFAULT_OUTPUT,
    prefixLength: DEFAULT_PREFIX_LENGTH,
    force: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (arg === '--force') {
      options.force = true;
      continue;
    }
    if (arg === '--input' || arg === '--results' || arg === '--out' || arg === '--prefix-length') {
      const value = argv[i + 1];
      if (!value) {
        throw new Error(`missing value for ${arg}`);
      }
      i += 1;
      if (arg === '--input') options.input = value;
      if (arg === '--results') options.results = value;
      if (arg === '--out') options.out = value;
      if (arg === '--prefix-length') options.prefixLength = Number(value);
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }

  if (!Number.isInteger(options.prefixLength) || options.prefixLength < 1 || options.prefixLength > 16) {
    throw new Error('--prefix-length must be an integer from 1 to 16');
  }

  return options;
}

async function ensureCleanOutputDir(outDir, force) {
  const existing = await stat(outDir).catch(() => null);
  if (!existing) {
    await mkdir(outDir, { recursive: true });
    return;
  }
  if (!existing.isDirectory()) {
    throw new Error(`output path exists and is not a directory: ${outDir}`);
  }

  const entries = await readdir(outDir);
  if (entries.length === 0) {
    return;
  }
  if (!force) {
    throw new Error(`output directory is not empty: ${outDir}; pass --force to replace generated shards`);
  }
  await rm(outDir, { recursive: true });
  await mkdir(outDir, { recursive: true });
}

function validateEntry(entry, where, prefixLength) {
  if (typeof entry.hash !== 'string' || !/^[0-9a-f]+$/i.test(entry.hash) || entry.hash.length < prefixLength) {
    throw new Error(`${where}: missing ${prefixLength}-character hex hash`);
  }

  if (!Number.isInteger(entry.ply) || entry.ply < 0) {
    throw new Error(`${where}: missing non-negative integer ply`);
  }

  return {
    hash: entry.hash.toLowerCase(),
    prefix: entry.hash.slice(0, prefixLength).toLowerCase(),
    ply: entry.ply,
  };
}

function parseBookLine(line, lineNumber, prefixLength) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch (error) {
    throw new Error(`line ${lineNumber}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  return validateEntry(entry, `line ${lineNumber}`, prefixLength);
}

function closeStream(stream) {
  return new Promise((resolve, reject) => {
    stream.end((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function writeShard(prefix, lines, outDir) {
  const filePath = path.join(outDir, `${prefix}.jsonl`);
  const stream = createWriteStream(filePath, { encoding: 'utf8' });
  let bytes = 0;

  for (const line of lines) {
    const text = `${line}\n`;
    bytes += Buffer.byteLength(text);
    if (!stream.write(text)) {
      await new Promise((resolve) => stream.once('drain', resolve));
    }
  }

  await closeStream(stream);
  return {
    path: `${prefix}.jsonl`,
    entries: lines.length,
    bytes,
  };
}

// Merge the ply-5 layer from solve_v4's per-task result files. Each task_*.json
// is a TaskResult object whose `entries` array holds BookEntry records in the
// same shape as the base book's JSONL lines. The set is partial — only the task
// files present in `resultsDir` are merged — so this is a no-op when the
// directory is missing or empty (book stays ply 0-4). Returns the count added.
async function mergeResults(resultsDir, prefixLength, addEntry) {
  const dir = path.resolve(resultsDir);
  const dirStat = await stat(dir).catch(() => null);
  if (!dirStat || !dirStat.isDirectory()) {
    return 0;
  }

  // Sort filenames so the shard contents are deterministic regardless of
  // readdir order.
  const files = (await readdir(dir))
    .filter((name) => name.startsWith('task_') && name.endsWith('.json'))
    .sort();

  let added = 0;
  for (const name of files) {
    const filePath = path.join(dir, name);
    let result;
    try {
      result = JSON.parse(await readFile(filePath, 'utf8'));
    } catch (error) {
      throw new Error(`${name}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    const entries = result?.entries;
    if (!Array.isArray(entries)) {
      throw new Error(`${name}: missing "entries" array`);
    }
    entries.forEach((entry, idx) => {
      const { hash, prefix, ply } = validateEntry(entry, `${name} entry ${idx}`, prefixLength);
      if (addEntry(hash, prefix, ply, JSON.stringify(entry))) {
        added += 1;
      }
    });
  }
  return added;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(options.input);
  const outDir = path.resolve(options.out);

  await ensureCleanOutputDir(outDir, options.force);

  const buckets = new Map();
  const seen = new Set();
  const plyRange = { min: null, max: null };

  // Add one already-serialized JSONL entry to its shard, ignoring duplicate
  // hashes. The base book (ply 0-4) is loaded first and wins over any later
  // ply-5 entry that somehow shares a hash.
  function addEntry(hash, prefix, ply, line) {
    if (seen.has(hash)) {
      return false;
    }
    seen.add(hash);
    plyRange.min = plyRange.min === null ? ply : Math.min(plyRange.min, ply);
    plyRange.max = plyRange.max === null ? ply : Math.max(plyRange.max, ply);
    const lines = buckets.get(prefix);
    if (lines) {
      lines.push(line);
    } else {
      buckets.set(prefix, [line]);
    }
    return true;
  }

  const reader = createInterface({
    input: createReadStream(inputPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let lineNumber = 0;
  for await (const line of reader) {
    lineNumber += 1;
    if (!line.trim()) {
      continue;
    }
    const { hash, prefix, ply } = parseBookLine(line, lineNumber, options.prefixLength);
    addEntry(hash, prefix, ply, line);
  }

  // The base book is complete through this ply; the ply-5 layer merged below is
  // partial. Consumers that need an exact (not partial) frontier — the AI's
  // live-solver cutoff and the early-ply book-backed bridge — must key off this
  // depth, while hints can use the full maxPly (which includes the partial ply).
  const completeMaxPly = plyRange.max;

  const ply5Added = await mergeResults(options.results, options.prefixLength, addEntry);
  let minPly = plyRange.min;
  let maxPly = plyRange.max;

  const shards = {};
  let totalBytes = 0;
  let totalEntries = 0;
  for (const prefix of [...buckets.keys()].sort()) {
    const shard = await writeShard(prefix, buckets.get(prefix), outDir);
    shards[prefix] = shard;
    totalBytes += shard.bytes;
    totalEntries += shard.entries;
  }

  const manifest = {
    version: 1,
    format: 'jsonl',
    prefixLength: options.prefixLength,
    totalEntries,
    totalBytes,
    minPly,
    maxPly,
    completeMaxPly,
    shards,
  };
  await writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`Wrote ${Object.keys(shards).length} shard(s), ${totalEntries} entries (${ply5Added} merged from ply-5 task results; complete through ply ${completeMaxPly}, partial to ply ${maxPly}) to ${path.relative(process.cwd(), outDir)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
