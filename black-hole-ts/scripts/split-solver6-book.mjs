#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_INPUT = 'artifacts/solver6_book.jsonl';
const DEFAULT_OUTPUT = 'public/books/solver6';
const DEFAULT_PREFIX_LENGTH = 3;

function usage() {
  console.log(`Usage:
  node scripts/split-solver6-book.mjs [--input <file>] [--out <dir>] [--prefix-length <n>] [--force]

Defaults:
  --input ${DEFAULT_INPUT}
  --out ${DEFAULT_OUTPUT}
  --prefix-length ${DEFAULT_PREFIX_LENGTH}
`);
}

function parseArgs(argv) {
  const options = {
    input: DEFAULT_INPUT,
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
    if (arg === '--input' || arg === '--out' || arg === '--prefix-length') {
      const value = argv[i + 1];
      if (!value) {
        throw new Error(`missing value for ${arg}`);
      }
      i += 1;
      if (arg === '--input') options.input = value;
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

function parseBookLine(line, lineNumber, prefixLength) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch (error) {
    throw new Error(`line ${lineNumber}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (typeof entry.hash !== 'string' || !/^[0-9a-f]+$/i.test(entry.hash) || entry.hash.length < prefixLength) {
    throw new Error(`line ${lineNumber}: missing ${prefixLength}-character hex hash`);
  }

  if (!Number.isInteger(entry.ply) || entry.ply < 0) {
    throw new Error(`line ${lineNumber}: missing non-negative integer ply`);
  }

  return {
    prefix: entry.hash.slice(0, prefixLength).toLowerCase(),
    ply: entry.ply,
  };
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

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(options.input);
  const outDir = path.resolve(options.out);

  await ensureCleanOutputDir(outDir, options.force);

  const buckets = new Map();
  const reader = createInterface({
    input: createReadStream(inputPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let lineNumber = 0;
  let minPly = null;
  let maxPly = null;
  for await (const line of reader) {
    lineNumber += 1;
    if (!line.trim()) {
      continue;
    }
    const { prefix, ply } = parseBookLine(line, lineNumber, options.prefixLength);
    minPly = minPly === null ? ply : Math.min(minPly, ply);
    maxPly = maxPly === null ? ply : Math.max(maxPly, ply);
    const lines = buckets.get(prefix);
    if (lines) {
      lines.push(line);
    } else {
      buckets.set(prefix, [line]);
    }
  }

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
    shards,
  };
  await writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`Wrote ${Object.keys(shards).length} shard(s), ${totalEntries} entries to ${path.relative(process.cwd(), outDir)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
