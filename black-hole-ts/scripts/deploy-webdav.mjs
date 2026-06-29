#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_WEBDAV_URL = 'https://webdav.example.com/user/files/example.invalid/blackhole';
const SUCCESS_STATUSES = new Set([200, 201, 202, 204, 207]);
const COLLECTION_EXISTS_STATUSES = new Set([200, 207]);
const DELETE_STATUSES = new Set([...SUCCESS_STATUSES, 404]);
const MKCOL_STATUSES = new Set([200, 201, 405]);
const MANIFEST_NAME = '.deploy-manifest.json';
const STATE_VERSION = 1;

// Transient failures get retried with exponential backoff. curl exit codes cover
// connection-level problems (DNS, connect, timeout, TLS, dropped/empty replies,
// partial transfers); HTTP statuses cover server-side hiccups and locks.
const MAX_ATTEMPTS = 4;
const RETRY_BASE_DELAY_MS = 500;
const RETRYABLE_CURL_EXIT_CODES = new Set([6, 7, 16, 18, 28, 35, 52, 55, 56, 92]);
const RETRYABLE_HTTP_STATUSES = new Set([423, 429, 500, 502, 503, 504, 507]);

class RetryableError extends Error {}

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
  const digest = manifestDigest(localManifest);
  const statePath = deployStatePath(currentUrl.href);

  await assertParentCollectionExists(newUrl, args.dryRun);

  // Resume an aborted deploy only when `.new` is still on the server AND a local
  // journal describes this exact build's plan and which files already landed.
  // Server state alone can't distinguish a correctly-uploaded file from a stale
  // seeded one, so without the journal we cannot trust a partial `.new`.
  // `--full` forces a clean from-scratch upload; dry-run never touches state.
  let state = null;
  if (!args.dryRun && !args.full && (await collectionExists(newUrl))) {
    state = await loadDeployState(statePath, currentUrl.href, digest);
    if (state) {
      const done = state.done.upload.length + state.done.delete.length;
      console.log(`Found existing ${newUrl.href}; resuming (${done} operations already applied).`);
    } else {
      console.warn(`Found existing ${newUrl.href} but no matching resume journal; starting clean.`);
    }
  }

  console.log('Preparing temporary collection...');
  // `.old` must be absent for the swap (MOVE live -> .old, Overwrite: F); always clear it.
  await curl('DELETE', oldUrl, { allowedStatuses: DELETE_STATUSES, auth, dryRun: args.dryRun });

  if (!state) {
    // Fresh deploy: discard any partial `.new`, then seed and plan from scratch.
    await curl('DELETE', newUrl, { allowedStatuses: DELETE_STATUSES, auth, dryRun: args.dryRun });

    // Skip the network read in dry-run and full mode; both fall through to a full upload.
    const remoteManifest = args.full || args.dryRun ? null : await downloadRemoteManifest(currentUrl);

    // Seed `.new` from the live collection with a server-side COPY so unchanged files
    // never get re-uploaded. Falls back to a from-scratch full upload if there is no
    // remote manifest (first deploy / drift) or the server does not support COPY.
    let mode = 'full';
    if (remoteManifest) {
      if (await tryServerCopy(currentUrl, newUrl)) {
        mode = 'incremental';
      } else {
        console.warn('Server-side COPY unavailable; falling back to a full upload.');
      }
    }

    let plan;
    if (mode === 'incremental') {
      const { toUpload, toDelete } = diffManifests(localManifest, remoteManifest);
      plan = { upload: toUpload, delete: toDelete };
    } else {
      await curl('MKCOL', newUrl, { allowedStatuses: MKCOL_STATUSES, auth, dryRun: args.dryRun });
      plan = { upload: dist.files.map((file) => file.relativePath), delete: [] };
    }

    state = {
      version: STATE_VERSION,
      target: currentUrl.href,
      manifest: digest,
      mode,
      plan,
      done: { upload: [], delete: [] },
    };
    // Persist only after `.new` is seeded, so a journal always implies a usable `.new`.
    await saveDeployState(statePath, state, args.dryRun);
  }

  // MKCOL is idempotent (existing dirs return 405), so refresh the full dir tree
  // for both fresh and resumed runs before uploading.
  for (const dir of dist.dirs) {
    await curl('MKCOL', childUrl(newUrl, dir, true), { allowedStatuses: MKCOL_STATUSES, auth, dryRun: args.dryRun });
  }

  const doneUpload = new Set(state.done.upload);
  const doneDelete = new Set(state.done.delete);
  const uploadSet = new Set(state.plan.upload);
  const pendingUploads = state.plan.upload.length - doneUpload.size;
  const pendingDeletes = state.plan.delete.length - doneDelete.size;
  console.log(
    `${state.mode === 'incremental' ? 'Incremental' : 'Full'} deploy: ` +
    `${pendingUploads} to upload, ${pendingDeletes} to delete ` +
    `(${dist.files.length - pendingUploads} unchanged or already uploaded).`,
  );

  // Journal each completed operation so an abort can resume here. Flush in batches
  // to limit disk churn; a crash between flushes just re-does a few idempotent PUTs.
  let dirty = 0;
  const recordDone = async (set, list, relativePath) => {
    if (args.dryRun) return;
    set.add(relativePath);
    list.push(relativePath);
    if ((dirty += 1) >= 20) {
      await saveDeployState(statePath, state, args.dryRun);
      dirty = 0;
    }
  };

  for (const file of dist.files) {
    if (!uploadSet.has(file.relativePath) || doneUpload.has(file.relativePath)) continue;
    await curl('PUT', childUrl(newUrl, file.relativePath, false), {
      auth,
      dryRun: args.dryRun,
      file: file.absolutePath,
      progress: true,
    });
    await recordDone(doneUpload, state.done.upload, file.relativePath);
  }

  for (const relativePath of state.plan.delete) {
    if (doneDelete.has(relativePath)) continue;
    await curl('DELETE', childUrl(newUrl, relativePath, false), {
      allowedStatuses: DELETE_STATUSES,
      auth,
      dryRun: args.dryRun,
    });
    await recordDone(doneDelete, state.done.delete, relativePath);
  }
  await saveDeployState(statePath, state, args.dryRun);

  await uploadManifest(newUrl, localManifest, args.dryRun);

  let currentMoved = false;
  try {
    console.log('Swapping collections...');
    await curl('MOVE', currentUrl, {
      allowedStatuses: SUCCESS_STATUSES,
      auth,
      dryRun: args.dryRun,
      headers: destinationHeaders(oldUrl),
      retry: false,
    });
    currentMoved = true;

    await curl('MOVE', newUrl, {
      allowedStatuses: SUCCESS_STATUSES,
      auth,
      dryRun: args.dryRun,
      headers: destinationHeaders(currentUrl),
      retry: false,
    });
  } catch (error) {
    if (currentMoved && !args.dryRun) {
      // Restoring the live collection is critical, so retry this one: re-running
      // MOVE .old -> live is safe (either it succeeds, or .old is still there to retry).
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

  if (!args.dryRun) {
    await unlink(statePath).catch(() => {});
  }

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

If a previous run aborted mid-upload, re-running resumes it: when the temporary
collection still exists on the server and a local journal matches this build, the
seed and already-uploaded files are skipped. Pass --full to discard the partial
collection and start clean.

Options:
  --url <url>      WebDAV URL of the live collection.
                   Defaults to WEBDAV_URL or ${DEFAULT_WEBDAV_URL}
  --dist <path>    Local build directory. Defaults to DIST_DIR or dist
  --full           Re-upload every file; ignore the deploy manifest and any
                   resumable partial upload, starting from a clean collection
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

// A stable hash of the build, so a resume journal is only reused for the exact
// same dist/ contents (a rebuilt dist invalidates a stale `.new`).
function manifestDigest(manifest) {
  const canonical = JSON.stringify(Object.keys(manifest).sort().map((key) => [key, manifest[key]]));
  return createHash('sha256').update(canonical).digest('hex');
}

// Journal lives outside dist/ and is namespaced by target so different deploy
// targets never collide. tmpdir is fine: if it's gone we simply start clean.
function deployStatePath(target) {
  const key = createHash('sha256').update(target).digest('hex').slice(0, 16);
  return path.join(os.tmpdir(), `black-hole-deploy-${key}.json`);
}

async function loadDeployState(statePath, target, digest) {
  let raw;
  try {
    raw = await readFile(statePath, 'utf8');
  } catch {
    return null;
  }
  try {
    const state = JSON.parse(raw);
    const valid =
      state?.version === STATE_VERSION &&
      state.target === target &&
      state.manifest === digest &&
      (state.mode === 'incremental' || state.mode === 'full') &&
      state.plan && Array.isArray(state.plan.upload) && Array.isArray(state.plan.delete) &&
      state.done && Array.isArray(state.done.upload) && Array.isArray(state.done.delete);
    return valid ? state : null;
  } catch {
    return null;
  }
}

async function saveDeployState(statePath, state, dryRun) {
  if (dryRun) return;
  const tmpPath = `${statePath}.tmp`;
  await writeFile(tmpPath, JSON.stringify(state));
  await rename(tmpPath, statePath);
}

async function downloadRemoteManifest(collectionRootUrl) {
  const manifestUrl = childUrl(collectionRootUrl, MANIFEST_NAME, false);
  const result = await curlRequest('GET', manifestUrl);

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

  const allowedStatuses = options.allowedStatuses ?? SUCCESS_STATUSES;
  // MOVE is not idempotent; a blind retry after a lost response could leave the
  // live collection gone. Callers opt out of retries via `retry: false`.
  const allowRetry = options.retry !== false;

  await runWithRetry(label, allowRetry, async () => {
    const result = await spawnCurl(args, { progress: options.progress });
    const { status, body } = parseCurlResult(result);

    if (result.code === 0 && allowedStatuses.has(status)) {
      return;
    }

    const detail = body ? `\n${body.trim()}` : result.stderr.trim();
    const message = `${label} failed${status ? ` with HTTP ${status}` : ''}.${detail ? ` ${detail}` : ''}`;
    throw isRetryable(result.code, status) ? new RetryableError(message) : new Error(message);
  });
}

function isRetryable(curlExitCode, status) {
  if (curlExitCode !== 0) {
    return RETRYABLE_CURL_EXIT_CODES.has(curlExitCode);
  }
  return RETRYABLE_HTTP_STATUSES.has(status);
}

async function runWithRetry(label, allowRetry, attemptFn) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await attemptFn();
    } catch (error) {
      const canRetry = allowRetry && error instanceof RetryableError && attempt < MAX_ATTEMPTS;
      if (!canRetry) {
        throw error;
      }
      const delayMs = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
      console.warn(
        `${label} failed (attempt ${attempt}/${MAX_ATTEMPTS}); retrying in ${delayMs}ms.\n${error.message}`,
      );
      await sleep(delayMs);
    }
  }
}

function parseCurlResult(result) {
  const output = result.stdout.trimEnd();
  const statusMatch = output.match(/(?:^|\n)(\d{3})$/);
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  const body = statusMatch ? output.slice(0, statusMatch.index) : output;
  return { status, body };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function curlRequest(method, url, { headers = [] } = {}) {
  const args = [
    '--silent',
    '--show-error',
    '--netrc-optional',
    '--write-out',
    '\\n%{http_code}',
    '--request',
    method,
  ];

  for (const [name, value] of headers) {
    args.push('--header', `${name}: ${value}`);
  }

  if (auth) {
    args.push('--user', `${auth.username}:${auth.password}`);
  }

  args.push(url.href);

  // Read-only probes (manifest GET, existence PROPFIND) must never abort the deploy:
  // retry transient connection errors, then report status 0 on giving up so callers
  // can degrade gracefully (full upload / treat as absent).
  try {
    return await runWithRetry(`${method} ${url.href}`, true, async () => {
      const result = await spawnCurl(args);
      const parsed = parseCurlResult(result);
      if (result.code !== 0 && RETRYABLE_CURL_EXIT_CODES.has(result.code)) {
        throw new RetryableError(`${method} ${url.href} failed (curl exit ${result.code}). ${result.stderr.trim()}`);
      }
      return parsed;
    });
  } catch (error) {
    console.warn(`Could not ${method} ${url.href}: ${error instanceof Error ? error.message : error}`);
    return { status: 0, body: '' };
  }
}

async function collectionExists(url) {
  const { status } = await curlRequest('PROPFIND', url, { headers: [['Depth', '0']] });
  return COLLECTION_EXISTS_STATUSES.has(status);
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
