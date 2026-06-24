#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_WEBDAV_URL = 'https://webdav.example.com/user/files/example.invalid/blackhole';
const SUCCESS_STATUSES = new Set([200, 201, 202, 204, 207]);
const COLLECTION_EXISTS_STATUSES = new Set([200, 207]);
const DELETE_STATUSES = new Set([...SUCCESS_STATUSES, 404]);
const MKCOL_STATUSES = new Set([200, 201, 405]);
const MANIFEST_NAME = '.deploy-manifest.json';

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error('Run with --help for usage.');
  process.exit(1);
}

if (args.help) {
  printUsage();
  process.exit(0);
}

const distDir = path.resolve(args.dist ?? process.env.DIST_DIR ?? 'dist');
const currentUrl = collectionUrl(args.url ?? process.env.WEBDAV_URL ?? DEFAULT_WEBDAV_URL);
const newUrl = siblingCollectionUrl(currentUrl, '.new');
const oldUrl = siblingCollectionUrl(currentUrl, '.old');
const auth = getAuth();

try {
  const dist = await collectDist(distDir);

  console.log(`Deploying ${dist.files.length} files from ${path.relative(process.cwd(), distDir) || distDir}`);
  console.log(`Live: ${currentUrl.href}`);
  console.log(`Next: ${newUrl.href}`);
  console.log(`Old:  ${oldUrl.href}`);

  console.log(`Hashing ${dist.files.length} files...`);
  const localManifest = await buildLocalManifest(dist.files);

  await assertParentCollectionExists(newUrl, args.dryRun);

  // Skip the network read in dry-run and full mode; both fall through to a full upload.
  const remoteManifest = args.full || args.dryRun ? null : await downloadRemoteManifest(currentUrl);

  console.log('Preparing temporary collection...');
  await curl('DELETE', newUrl, { allowedStatuses: DELETE_STATUSES, auth, dryRun: args.dryRun });
  await curl('DELETE', oldUrl, { allowedStatuses: DELETE_STATUSES, auth, dryRun: args.dryRun });

  // Seed `.new` from the live collection with a server-side COPY so unchanged files
  // never get re-uploaded. Falls back to a from-scratch full upload if there is no
  // remote manifest (first deploy / drift) or the server does not support COPY.
  let incremental = false;
  if (remoteManifest) {
    incremental = await tryServerCopy(currentUrl, newUrl);
    if (!incremental) {
      console.warn('Server-side COPY unavailable; falling back to a full upload.');
    }
  }

  if (incremental) {
    const { toUpload, toDelete } = diffManifests(localManifest, remoteManifest);
    console.log(
      `Incremental deploy: ${toUpload.length} to upload, ${toDelete.length} to delete ` +
      `(${dist.files.length - toUpload.length} unchanged).`,
    );

    // MKCOL is idempotent (existing dirs return 405), so refresh the full dir tree.
    for (const dir of dist.dirs) {
      await curl('MKCOL', childUrl(newUrl, dir, true), { allowedStatuses: MKCOL_STATUSES, auth, dryRun: args.dryRun });
    }

    const uploadSet = new Set(toUpload);
    for (const file of dist.files) {
      if (!uploadSet.has(file.relativePath)) continue;
      await curl('PUT', childUrl(newUrl, file.relativePath, false), {
        auth,
        dryRun: args.dryRun,
        file: file.absolutePath,
        progress: true,
      });
    }

    for (const relativePath of toDelete) {
      await curl('DELETE', childUrl(newUrl, relativePath, false), {
        allowedStatuses: DELETE_STATUSES,
        auth,
        dryRun: args.dryRun,
      });
    }
  } else {
    await curl('MKCOL', newUrl, { allowedStatuses: MKCOL_STATUSES, auth, dryRun: args.dryRun });

    console.log(`Creating ${dist.dirs.length} directories...`);
    for (const dir of dist.dirs) {
      await curl('MKCOL', childUrl(newUrl, dir, true), { allowedStatuses: MKCOL_STATUSES, auth, dryRun: args.dryRun });
    }

    console.log(`Uploading ${dist.files.length} files...`);
    for (const file of dist.files) {
      await curl('PUT', childUrl(newUrl, file.relativePath, false), {
        auth,
        dryRun: args.dryRun,
        file: file.absolutePath,
        progress: true,
      });
    }
  }

  await uploadManifest(newUrl, localManifest, args.dryRun);

  let currentMoved = false;
  try {
    console.log('Swapping collections...');
    await curl('MOVE', currentUrl, {
      allowedStatuses: SUCCESS_STATUSES,
      auth,
      dryRun: args.dryRun,
      headers: destinationHeaders(oldUrl),
    });
    currentMoved = true;

    await curl('MOVE', newUrl, {
      allowedStatuses: SUCCESS_STATUSES,
      auth,
      dryRun: args.dryRun,
      headers: destinationHeaders(currentUrl),
    });
  } catch (error) {
    if (currentMoved && !args.dryRun) {
      console.error('Deploy failed after moving the live collection. Attempting rollback...');
      await curl('MOVE', oldUrl, {
        allowedStatuses: SUCCESS_STATUSES,
        auth,
        headers: destinationHeaders(currentUrl),
      });
    }
    throw error;
  }

  console.log('Cleaning up old collection...');
  await curl('DELETE', oldUrl, { allowedStatuses: DELETE_STATUSES, auth, dryRun: args.dryRun });

  console.log(args.dryRun ? 'Dry run complete.' : 'Deploy complete.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

function parseArgs(argv) {
  const parsed = {
    dist: undefined,
    dryRun: false,
    full: false,
    help: false,
    url: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      parsed.dryRun = true;
    } else if (arg === '--full') {
      parsed.full = true;
    } else if (arg === '--help' || arg === '-h') {
      parsed.help = true;
    } else if (arg === '--dist') {
      parsed.dist = requiredValue(argv, i);
      i += 1;
    } else if (arg.startsWith('--dist=')) {
      parsed.dist = arg.slice('--dist='.length);
    } else if (arg === '--url') {
      parsed.url = requiredValue(argv, i);
      i += 1;
    } else if (arg.startsWith('--url=')) {
      parsed.url = arg.slice('--url='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return parsed;
}

function requiredValue(argv, index) {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`Missing value for ${argv[index]}`);
  }
  return value;
}

function printUsage() {
  console.log(`Usage: npm run deploy -- [options]

Uploads dist/ to a temporary WebDAV collection, swaps it into place, then deletes
the previous collection. Unchanged files are skipped: the live collection is
duplicated server-side (WebDAV COPY) and only files whose content hash differs
from the previous deploy's manifest are re-uploaded.

Options:
  --url <url>      WebDAV URL of the live collection.
                   Defaults to WEBDAV_URL or ${DEFAULT_WEBDAV_URL}
  --dist <path>    Local build directory. Defaults to DIST_DIR or dist
  --full           Re-upload every file, ignoring the previous deploy manifest
  --dry-run        Print curl operations without contacting the server
  -h, --help       Show this help

Authentication:
  Preferred: add credentials for the host to ~/.netrc.
  Alternative: set WEBDAV_USERNAME and WEBDAV_PASSWORD.
`);
}

async function collectDist(root) {
  const rootStat = await stat(root).catch(() => null);
  if (!rootStat?.isDirectory()) {
    throw new Error(`Build directory does not exist: ${root}`);
  }

  const dirs = [];
  const files = [];

  async function walk(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name);
      const relativePath = path.relative(root, absolutePath).split(path.sep).join('/');
      if (entry.isDirectory()) {
        dirs.push(relativePath);
        await walk(absolutePath);
      } else if (entry.isFile()) {
        files.push({ absolutePath, relativePath });
      }
    }
  }

  await walk(root);

  if (files.length === 0) {
    throw new Error(`Build directory has no files: ${root}`);
  }

  dirs.sort((a, b) => a.localeCompare(b));
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  return { dirs, files };
}

function hashFile(absolutePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(absolutePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function buildLocalManifest(files) {
  const entries = {};
  for (const file of files) {
    entries[file.relativePath] = await hashFile(file.absolutePath);
  }
  return entries;
}

function diffManifests(local, remote) {
  const toUpload = [];
  for (const [relativePath, hash] of Object.entries(local)) {
    if (remote[relativePath] !== hash) {
      toUpload.push(relativePath);
    }
  }

  const toDelete = [];
  for (const relativePath of Object.keys(remote)) {
    if (!(relativePath in local)) {
      toDelete.push(relativePath);
    }
  }

  return { toUpload, toDelete };
}

async function downloadRemoteManifest(collectionRootUrl) {
  const manifestUrl = childUrl(collectionRootUrl, MANIFEST_NAME, false);
  const result = await curlGet(manifestUrl);

  if (result.status === 404 || result.status === 0) {
    return null;
  }
  if (result.status !== 200) {
    console.warn(`Could not read remote manifest (HTTP ${result.status}); doing a full upload.`);
    return null;
  }

  try {
    const parsed = JSON.parse(result.body);
    if (!parsed || typeof parsed.files !== 'object' || parsed.files === null) {
      console.warn('Remote manifest is missing a "files" map; doing a full upload.');
      return null;
    }
    return parsed.files;
  } catch {
    console.warn('Remote manifest is not valid JSON; doing a full upload.');
    return null;
  }
}

async function uploadManifest(collectionRootUrl, localManifest, dryRun) {
  const manifestUrl = childUrl(collectionRootUrl, MANIFEST_NAME, false);
  const entryCount = Object.keys(localManifest).length;

  if (dryRun) {
    console.log(`[dry-run] PUT ${manifestUrl.href} (deploy manifest, ${entryCount} entries)`);
    return;
  }

  const tmpPath = path.join(os.tmpdir(), `deploy-manifest-${process.pid}-${Date.now()}.json`);
  await writeFile(tmpPath, JSON.stringify({ version: 1, files: localManifest }));
  try {
    await curl('PUT', manifestUrl, { auth, file: tmpPath });
  } finally {
    await unlink(tmpPath).catch(() => {});
  }
}

async function tryServerCopy(fromUrl, toUrl) {
  try {
    await curl('COPY', fromUrl, { allowedStatuses: SUCCESS_STATUSES, auth, headers: copyHeaders(toUrl) });
    return true;
  } catch (error) {
    console.warn(`Server-side COPY failed: ${error instanceof Error ? error.message : error}`);
    // Clean up any partial copy so the full-upload fallback starts from nothing.
    await curl('DELETE', toUrl, { allowedStatuses: DELETE_STATUSES, auth }).catch(() => {});
    return false;
  }
}

function collectionUrl(value) {
  const url = new URL(urlWithScheme(value));
  if (!url.pathname.endsWith('/')) {
    url.pathname = `${url.pathname}/`;
  }
  return url;
}

function urlWithScheme(value) {
  return /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`;
}

function siblingCollectionUrl(sourceUrl, suffix) {
  const url = new URL(sourceUrl.href);
  const segments = url.pathname.replace(/\/+$/, '').split('/');
  const lastSegment = segments.pop();
  if (!lastSegment) {
    throw new Error(`Cannot derive sibling collection from URL: ${sourceUrl.href}`);
  }
  segments.push(`${lastSegment}${suffix}`);
  url.pathname = `${segments.join('/')}/`;
  return url;
}

function parentCollectionUrl(sourceUrl) {
  const url = new URL(sourceUrl.href);
  const segments = url.pathname.replace(/\/+$/, '').split('/');
  segments.pop();
  url.pathname = `${segments.join('/')}/`;
  return url;
}

function childUrl(baseUrl, relativePath, isDirectory) {
  const url = new URL(baseUrl.href);
  const basePath = url.pathname.replace(/\/+$/, '');
  const encodedRelativePath = relativePath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  url.pathname = `${basePath}/${encodedRelativePath}${isDirectory ? '/' : ''}`;
  return url;
}

async function assertParentCollectionExists(url, dryRun) {
  const parentUrl = parentCollectionUrl(url);
  try {
    await curl('PROPFIND', parentUrl, {
      allowedStatuses: COLLECTION_EXISTS_STATUSES,
      auth,
      dryRun,
      headers: [['Depth', '0']],
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Parent WebDAV collection is not accessible: ${parentUrl.href}\n` +
      `Fastmail will return HTTP 409 for MKCOL when the parent collection does not exist.\n` +
      `Check that WEBDAV_URL points to the live collection under the correct WebDAV parent.\n\n` +
      reason,
    );
  }
}

function destinationHeaders(destinationUrl) {
  return [
    ['Destination', destinationUrl.href],
    ['Overwrite', 'F'],
  ];
}

function copyHeaders(destinationUrl) {
  return [
    ['Destination', destinationUrl.href],
    ['Depth', 'infinity'],
    ['Overwrite', 'T'],
  ];
}

function getAuth() {
  const username = process.env.WEBDAV_USERNAME;
  const password = process.env.WEBDAV_PASSWORD;
  if ((username && !password) || (!username && password)) {
    throw new Error('Set both WEBDAV_USERNAME and WEBDAV_PASSWORD, or neither.');
  }
  return username && password ? { username, password } : null;
}

async function curl(method, url, options = {}) {
  const args = options.progress
    ? [
        '--progress-bar',
        '--show-error',
        '--netrc-optional',
        '--write-out',
        '\\n%{http_code}',
        '--request',
        method,
      ]
    : [
        '--silent',
        '--show-error',
        '--netrc-optional',
        '--write-out',
        '\\n%{http_code}',
        '--request',
        method,
      ];

  for (const [name, value] of options.headers ?? []) {
    args.push('--header', `${name}: ${value}`);
  }

  if (options.auth) {
    args.push('--user', `${options.auth.username}:${options.auth.password}`);
  }

  if (options.file) {
    args.push('--upload-file', options.file);
  }

  args.push(url.href);

  const label = method === 'PUT' && options.file
    ? `${method} ${path.relative(process.cwd(), options.file)} -> ${url.href}`
    : `${method} ${url.href}`;

  if (options.dryRun) {
    console.log(`[dry-run] curl ${redactedArgs(args).join(' ')}`);
    return;
  }

  const result = await spawnCurl(args, { progress: options.progress });
  const output = result.stdout.trimEnd();
  const statusMatch = output.match(/(?:^|\n)(\d{3})$/);
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  const body = statusMatch ? output.slice(0, statusMatch.index).trim() : output;
  const allowedStatuses = options.allowedStatuses ?? SUCCESS_STATUSES;

  if (result.code !== 0 || !allowedStatuses.has(status)) {
    const detail = body ? `\n${body}` : result.stderr.trim();
    throw new Error(`${label} failed${status ? ` with HTTP ${status}` : ''}.${detail ? ` ${detail}` : ''}`);
  }
}

async function curlGet(url) {
  const args = [
    '--silent',
    '--show-error',
    '--netrc-optional',
    '--write-out',
    '\\n%{http_code}',
    '--request',
    'GET',
  ];

  if (auth) {
    args.push('--user', `${auth.username}:${auth.password}`);
  }

  args.push(url.href);

  const result = await spawnCurl(args);
  const output = result.stdout.trimEnd();
  const statusMatch = output.match(/(?:^|\n)(\d{3})$/);
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  const body = statusMatch ? output.slice(0, statusMatch.index) : output;

  return { status, body };
}

function spawnCurl(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('curl', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (options.progress) {
        process.stderr.write(chunk);
      }
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

function redactedArgs(args) {
  const redacted = [];
  for (let i = 0; i < args.length; i += 1) {
    redacted.push(args[i] === '--user' ? '--user' : args[i]);
    if (args[i] === '--user') {
      redacted.push('***');
      i += 1;
    }
  }
  return redacted;
}

process.on('unhandledRejection', (error) => {
  console.error(error);
  process.exit(1);
});
