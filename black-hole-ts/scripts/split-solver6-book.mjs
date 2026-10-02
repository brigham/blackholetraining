#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_INPUT = '../opening-book/book_v3.jsonl';
const DEFAULT_RESULTS = '../opening-book/results';
const DEFAULT_OUTPUT = 'public/books/solver6';
const DEFAULT_SLICE_LENGTH = 3;
const MANIFEST_NAME = 'manifest-v2.json';
const SHARD_VERSION_PREFIX = 'v2-';

function usage() {
  console.log(`Usage:
  node scripts/split-solver6-book.mjs [--input <file>] [--results <dir>] [--out <dir>] [--slice-length <n>] [--slice-start <n>] [--force] [--allow-shrink]

The base book (--input) is complete through ply 4. The ply-5 layer is merged in
from the per-task JSON files (task_*.json) under --results, each produced by
black-hole-go/cmd/solve_v4. The merge is partial: only the ply-5 positions whose
task files have been downloaded are included.

Defaults:
  --input ${DEFAULT_INPUT}
  --results ${DEFAULT_RESULTS}
  --out ${DEFAULT_OUTPUT}
  --slice-length ${DEFAULT_SLICE_LENGTH}
  --slice-start 13 (defaults to the suffix: 16 - slice length)

Replacing existing shards requires --force. Shards are built in a staging
directory and swapped in only on success, and the swap is refused if the new
book would have fewer entries or a lower (complete) max ply than the existing
manifest, unless --allow-shrink is also passed.
`);
}

function parseArgs(argv) {
  const options = {
    input: DEFAULT_INPUT,
    results: DEFAULT_RESULTS,
    out: DEFAULT_OUTPUT,
    sliceLength: DEFAULT_SLICE_LENGTH,
    sliceStart: null,
    force: false,
    allowShrink: false,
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
    if (arg === '--allow-shrink') {
      options.allowShrink = true;
      continue;
    }
    if (arg === '--input' || arg === '--results' || arg === '--out' || arg === '--slice-length' || arg === '--slice-start' || arg === '--prefix-length') {
      const value = argv[i + 1];
      if (!value) {
        throw new Error(`missing value for ${arg}`);
      }
      i += 1;
      if (arg === '--input') options.input = value;
      if (arg === '--results') options.results = value;
      if (arg === '--out') options.out = value;
      if (arg === '--slice-length' || arg === '--prefix-length') options.sliceLength = Number(value);
      if (arg === '--slice-start') options.sliceStart = Number(value);
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }

  if (!Number.isInteger(options.sliceLength) || options.sliceLength < 1 || options.sliceLength > 16) {
    throw new Error('--slice-length must be an integer from 1 to 16');
  }
  options.sliceStart ??= 16 - options.sliceLength;
  if (!Number.isInteger(options.sliceStart) || options.sliceStart < 0 || options.sliceStart + options.sliceLength > 16) {
    throw new Error('--slice-start must be a non-negative integer whose slice fits within a 16-character hash');
  }

  return options;
}

function isGeneratedFile(name) {
  return name === MANIFEST_NAME || (name.startsWith(SHARD_VERSION_PREFIX) && name.endsWith('.jsonl'));
}

// Check the output directory before doing any work. Returns the existing
// manifest (or null when there is nothing to replace). Never deletes anything.
async function checkOutputDir(outDir, force) {
  const existing = await stat(outDir).catch(() => null);
  if (!existing) {
    return null;
  }
  if (!existing.isDirectory()) {
    throw new Error(`output path exists and is not a directory: ${outDir}`);
  }

  const entries = await readdir(outDir);
  if (entries.length === 0) {
    return null;
  }
  if (!force) {
    throw new Error(`output directory is not empty: ${outDir}; pass --force to replace generated shards`);
  }
  const foreign = entries.filter((name) => !isGeneratedFile(name));
  if (foreign.length > 0) {
    throw new Error(`output directory contains files this script did not generate (${foreign.slice(0, 5).join(', ')}); refusing to replace ${outDir}`);
  }
  try {
    return JSON.parse(await readFile(path.join(outDir, MANIFEST_NAME), 'utf8'));
  } catch {
    return null;
  }
}

// Refuse to replace a book with a smaller one: that almost always means a
// missing --results dir or a plies-0-4-only input, not an intentional change.
function checkNotShrinking(previous, next, allowShrink) {
  if (!previous) {
    return;
  }
  const problems = [];
  for (const key of ['totalEntries', 'maxPly', 'completeMaxPly']) {
    if (Number.isFinite(previous[key]) && !(next[key] >= previous[key])) {
      problems.push(`${key} ${previous[key]} -> ${next[key]}`);
    }
  }
  if (problems.length === 0) {
    return;
  }
  const message = `new book is smaller than the existing one (${problems.join(', ')})`;
  if (!allowShrink) {
    throw new Error(`${message}; existing shards left untouched. Pass --allow-shrink to replace them anyway.`);
  }
  console.warn(`warning: ${message}; replacing anyway (--allow-shrink)`);
}

// Move the fully written staging dir into place, removing only generated
// files from the old output.
async function swapInOutput(stagingDir, outDir) {
  const existing = await stat(outDir).catch(() => null);
  if (!existing) {
    await rename(stagingDir, outDir);
    return;
  }
  const retiredDir = `${outDir}.old-${process.pid}`;
  await rename(outDir, retiredDir);
  await rename(stagingDir, outDir);
  const leftovers = (await readdir(retiredDir)).filter((name) => !isGeneratedFile(name));
  if (leftovers.length > 0) {
    console.warn(`warning: kept ${retiredDir}; it contains unexpected files: ${leftovers.join(', ')}`);
    return;
  }
  await rm(retiredDir, { recursive: true });
}

function validateEntry(entry, where, sliceStart, sliceLength) {
  if (typeof entry.hash !== 'string' || !/^[0-9a-f]{16}$/i.test(entry.hash)) {
    throw new Error(`${where}: expected a 16-character hex hash`);
  }

  if (!Number.isInteger(entry.ply) || entry.ply < 0) {
    throw new Error(`${where}: missing non-negative integer ply`);
  }

  return {
    hash: entry.hash.toLowerCase(),
    shardKey: entry.hash.slice(sliceStart, sliceStart + sliceLength).toLowerCase(),
    ply: entry.ply,
  };
}

function parseBookLine(line, lineNumber, sliceStart, sliceLength) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch (error) {
    throw new Error(`line ${lineNumber}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  return validateEntry(entry, `line ${lineNumber}`, sliceStart, sliceLength);
}

function closeStream(stream) {
  return new Promise((resolve, reject) => {
    stream.end((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function writeShard(shardKey, lines, outDir) {
  const shardName = `${SHARD_VERSION_PREFIX}${shardKey}.jsonl`;
  const filePath = path.join(outDir, shardName);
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
    path: shardName,
    entries: lines.length,
    bytes,
  };
}

// Merge the ply-5 layer from solve_v4's per-task result files. Each task_*.json
// is a TaskResult object whose `entries` array holds BookEntry records in the
// same shape as the base book's JSONL lines. The set is partial — only the task
// files present in `resultsDir` are merged — so this is a no-op when the
// directory is missing or empty (book stays ply 0-4). Returns the count added.
async function mergeResults(resultsDir, sliceStart, sliceLength, addEntry) {
  const dir = path.resolve(resultsDir);
  const dirStat = await stat(dir).catch(() => null);
  if (!dirStat || !dirStat.isDirectory()) {
    console.warn(`warning: ply-5 results dir not found: ${dir}; the book will only contain the input's plies`);
    return 0;
  }

  // Sort filenames so the shard contents are deterministic regardless of
  // readdir order.
  const files = (await readdir(dir))
    .filter((name) => name.startsWith('task_') && name.endsWith('.json'))
    .sort();
  if (files.length === 0) {
    console.warn(`warning: no task_*.json files in ${dir}; the book will only contain the input's plies`);
  }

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
      const { hash, shardKey, ply } = validateEntry(entry, `${name} entry ${idx}`, sliceStart, sliceLength);
      if (addEntry(hash, shardKey, ply, JSON.stringify(entry))) {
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

  const previousManifest = await checkOutputDir(outDir, options.force);

  const buckets = new Map();
  const seen = new Set();
  const plyRange = { min: null, max: null };

  // Add one already-serialized JSONL entry to its shard, ignoring duplicate
  // hashes. The base book (ply 0-4) is loaded first and wins over any later
  // ply-5 entry that somehow shares a hash.
  function addEntry(hash, shardKey, ply, line) {
    if (seen.has(hash)) {
      return false;
    }
    seen.add(hash);
    plyRange.min = plyRange.min === null ? ply : Math.min(plyRange.min, ply);
    plyRange.max = plyRange.max === null ? ply : Math.max(plyRange.max, ply);
    const lines = buckets.get(shardKey);
    if (lines) {
      lines.push(line);
    } else {
      buckets.set(shardKey, [line]);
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
    const { hash, shardKey, ply } = parseBookLine(line, lineNumber, options.sliceStart, options.sliceLength);
    addEntry(hash, shardKey, ply, line);
  }

  // The base book is complete through this ply; the ply-5 layer merged below is
  // partial. Consumers that need an exact (not partial) frontier — the AI's
  // live-solver cutoff and the early-ply book-backed bridge — must key off this
  // depth, while hints can use the full maxPly (which includes the partial ply).
  const completeMaxPly = plyRange.max;

  const ply5Added = await mergeResults(options.results, options.sliceStart, options.sliceLength, addEntry);
  let minPly = plyRange.min;
  let maxPly = plyRange.max;

  let totalEntries = 0;
  for (const lines of buckets.values()) {
    totalEntries += lines.length;
  }
  checkNotShrinking(previousManifest, { totalEntries, maxPly, completeMaxPly }, options.allowShrink);

  const stagingDir = `${outDir}.staging-${process.pid}`;
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(stagingDir, { recursive: true });
  try {
    const shards = {};
    let totalBytes = 0;
    for (const shardKey of [...buckets.keys()].sort()) {
      const shard = await writeShard(shardKey, buckets.get(shardKey), stagingDir);
      shards[shardKey] = shard;
      totalBytes += shard.bytes;
    }

    const manifest = {
      version: 2,
      format: 'jsonl',
      hashSliceStart: options.sliceStart,
      hashSliceLength: options.sliceLength,
      totalEntries,
      totalBytes,
      minPly,
      maxPly,
      completeMaxPly,
      shards,
    };
    await writeFile(path.join(stagingDir, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
    await swapInOutput(stagingDir, outDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }

  const shardCount = new Set(buckets.keys()).size;
  console.log(`Wrote ${shardCount} shard(s), ${totalEntries} entries (${ply5Added} merged from ply-5 task results; complete through ply ${completeMaxPly}, partial to ply ${maxPly}) to ${path.relative(process.cwd(), outDir)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
