#!/usr/bin/env node
/**
 * Fetch Bare Kit prebuilds for the Android and iOS hosts into `prebuilds/`
 * (gitignored).
 *
 * Usage:
 *   node scripts/fetch-prebuilds.ts            # version pinned in the lockfile
 *   node scripts/fetch-prebuilds.ts <version>  # must equal the lockfile version
 *
 * Needs only Node built-ins and `unzip`, and no token: the asset is fetched
 * from the public release download URL (so CI runs it with no credential),
 * with retries and a fallback to the public REST API asset endpoint.
 *
 * Supply-chain integrity (issue #55): `scripts/prebuilds.lock.json` is the
 * single source for the upstream `repo`, the pinned `version`, each release
 * asset's SHA-256 and the paths to `extract` from it. The script:
 *   1. downloads the asset into a fresh temp dir (never the repo root),
 *   2. refuses to go on without a real SHA-256, or on a mismatch,
 *   3. refuses an archive with absolute, `..` or symlink entries,
 *   4. extracts into a staging dir, re-checks it for symlinks, and only then
 *      replaces `prebuilds/<dir>` wholesale (no stale files from an older
 *      version survive).
 * Any failure exits non-zero and leaves `prebuilds/` as it was.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(scriptDir);
const lockPath = path.join(scriptDir, 'prebuilds.lock.json');

interface VerifySha256Options {
  name: string;
  expected: string | undefined;
  actual: string;
}

/** Throw unless `expected` is a real SHA-256 equal to `actual`. */
export function verifySha256(options: VerifySha256Options) {
  const { name, expected, actual } = options;
  if (!expected || !/^[0-9a-f]{64}$/i.test(expected)) {
    throw new Error(
      `${name} has no real SHA-256 in prebuilds.lock.json ` +
        `(${expected ?? 'missing'}). Refusing to unpack an unverified ` +
        `prebuild.\nWhen bumping bare-kit, record this download's hash only ` +
        `after checking it against the upstream release:\n  ${actual}`,
    );
  }
  if (expected.toLowerCase() !== actual.toLowerCase()) {
    throw new Error(
      `Checksum verification FAILED for ${name}.\n` +
        `  expected: ${expected}\n  actual:   ${actual}\n` +
        `Do not bypass this check: investigate whether the release was ` +
        `tampered with or the lockfile is stale.`,
    );
  }
}

/** Throw on any archive entry name that could land outside the target dir. */
export function checkEntryNames(names: string[]) {
  for (const name of names) {
    const segments = name.split('/');
    if (
      name.startsWith('/') ||
      name.includes('\\') ||
      /^[A-Za-z]:/.test(name) ||
      segments.includes('..')
    ) {
      throw new Error(`Refusing archive entry outside the target: ${name}`);
    }
  }
}

/**
 * Entry names that `zipinfo` (`unzip -Z`) lists as symlinks. A symlink entry
 * followed by a file "inside" it is how a zip writes outside its target dir.
 */
export function symlinkEntries(zipinfoListing: string) {
  return zipinfoListing
    .split('\n')
    .filter((line) => /^l[rwxsStT-]{9}\s/.test(line))
    .map((line) => line.trim().split(/\s+/).slice(8).join(' '));
}

/** Real directory listing; the default `readdir` for `findSymlinks`. */
export function unsafeReaddir(dir: string) {
  return readdirSync(dir);
}

/** Real lstat; the default `lstat` for `findSymlinks`. */
export function unsafeLstat(file: string) {
  return lstatSync(file);
}

interface FindSymlinksOptions {
  readdir?: (dir: string) => string[];
  lstat?: (file: string) => {
    isSymbolicLink(): boolean;
    isDirectory(): boolean;
  };
}

/**
 * Every symlink under `dir` (relative paths), found with lstat. Symlinked
 * directories are reported but not descended into.
 * @param {string} dir
 * @param {{
 *   readdir?: (dir: string) => string[],
 *   lstat?: (file: string) => { isSymbolicLink(): boolean, isDirectory(): boolean },
 * }} [options] injectable filesystem reads; default to the real ones
 * @returns {string[]}
 */
export function findSymlinks(dir: string, options: FindSymlinksOptions = {}) {
  const readdir = options.readdir ?? unsafeReaddir;
  const lstat = options.lstat ?? unsafeLstat;
  const out: string[] = [];
  walk('');
  return out;

  function walk(rel: string) {
    for (const entry of readdir(path.join(dir, rel))) {
      const child = path.join(rel, entry);
      const stat = lstat(path.join(dir, child));
      if (stat.isSymbolicLink()) out.push(child);
      else if (stat.isDirectory()) walk(child);
    }
  }
}

const RETRY_DELAYS_MS = [2000, 5000, 10000];

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

interface FetchBytesOptions {
  headers: Record<string, string>;
  fetchImpl: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  log: (message: string) => void;
}

/** GET `url` as bytes; retries network errors and 5xx/429 answers. */
async function fetchBytes(url: string, options: FetchBytesOptions) {
  const { headers, fetchImpl, sleep, log } = options;
  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) {
      const ms = RETRY_DELAYS_MS[attempt - 1];
      const seconds = ms / 1000;
      log(`  ${lastError?.message}; retrying in ${seconds} s`);
      await sleep(ms);
    }
    let res;
    try {
      res = await fetchImpl(url, { headers });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      lastError = new Error(`GET ${url} -> ${reason}`);
      continue;
    }
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    lastError = new Error(`GET ${url} -> HTTP ${res.status}`);
    if (res.status < 500 && res.status !== 429) throw lastError;
  }
  throw lastError;
}

interface DownloadAssetOptions {
  repo: string;
  version: string;
  assetName: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

interface GithubAsset {
  name: string;
  url?: string;
}

/**
 * Download a release asset. The public download URL is tried first; if it
 * keeps failing (github.com release downloads sometimes 504 from CI runners
 * while the API serves the same file), the asset is fetched through the
 * REST API instead. Either way the caller checks the SHA-256 pinned in
 * the lockfile, so the source does not change what is trusted.
 */
export async function downloadAsset(options: DownloadAssetOptions) {
  const {
    repo,
    version,
    assetName,
    fetchImpl = fetch,
    sleep = wait,
    log = console.log,
  } = options;
  const io = { fetchImpl, sleep, log };
  const url = `https://github.com/${repo}/releases/download/${version}/${assetName}`;
  log(`Fetching ${url} ...`);
  let directError: Error;
  try {
    return await fetchBytes(url, { ...io, headers: {} });
  } catch (err) {
    directError = err instanceof Error ? err : new Error(String(err));
  }
  const api = `https://api.github.com/repos/${repo}/releases/tags/${version}`;
  log(`${directError.message}; trying the GitHub API (${api}) ...`);
  const json = { Accept: 'application/vnd.github+json' };
  const release: { assets?: GithubAsset[] } = JSON.parse(
    (await fetchBytes(api, { ...io, headers: json })).toString('utf8'),
  );
  const asset = (release.assets ?? []).find((a) => a.name === assetName);
  if (!asset || typeof asset.url !== 'string') {
    throw new Error(`Release ${version} of ${repo} has no asset ${assetName}`);
  }
  return fetchBytes(asset.url, {
    ...io,
    headers: { Accept: 'application/octet-stream' },
  });
}

/** Top-level directories named by `extract` patterns (`android/*` → android). */
export function extractRoots(patterns: string[]) {
  const roots = patterns.map((p) => p.split('/')[0]);
  for (const r of roots) {
    if (!r || r === '.' || r === '..' || r.includes('*')) {
      throw new Error(`Bad extract pattern in prebuilds.lock.json: ${r}`);
    }
  }
  return [...new Set(roots)];
}

interface LockArtifact {
  sha256?: string;
  extract?: string[];
}

interface PrebuildsLock {
  repo: string;
  version: string;
  artifacts?: Record<string, LockArtifact>;
}

async function main() {
  let lock: PrebuildsLock;
  try {
    lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`prebuilds.lock.json missing or unreadable: ${reason}`, {
      cause: err,
    });
  }
  const version = process.argv[2] ?? lock.version;
  if (lock.version !== version) {
    throw new Error(
      `Lockfile version mismatch: lockfile has ${lock.version}, fetch ` +
        `requested ${version}. Update scripts/prebuilds.lock.json when ` +
        `bumping the bare-kit version.`,
    );
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(lock.repo ?? '')) {
    throw new Error(`prebuilds.lock.json has no valid "repo": ${lock.repo}`);
  }
  if (!/^[\w.-]+$/.test(version)) {
    throw new Error(`prebuilds.lock.json has no valid "version": ${version}`);
  }

  const prebuilds = path.join(root, 'prebuilds');
  mkdirSync(prebuilds, { recursive: true });
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ekrooh-prebuilds-'));
  try {
    for (const [assetName, entry] of Object.entries(lock.artifacts ?? {})) {
      const patterns = entry.extract ?? [];
      const roots = extractRoots(patterns);

      if (!/^[\w.-]+$/.test(assetName)) {
        throw new Error(`Bad asset name in prebuilds.lock.json: ${assetName}`);
      }
      const bytes = await downloadAsset({
        repo: lock.repo,
        version,
        assetName,
      });
      const archive = path.join(tmp, assetName);
      writeFileSync(archive, bytes);

      // Verify integrity before looking inside (fail closed).
      const actual = createHash('sha256').update(bytes).digest('hex');
      verifySha256({
        name: `${assetName} (${version})`,
        expected: entry.sha256,
        actual,
      });
      console.log(`Verified SHA-256 of ${assetName}: ${actual}`);

      const names = execFileSync('unzip', ['-Z1', archive], {
        encoding: 'utf8',
      })
        .split('\n')
        .filter(Boolean);
      checkEntryNames(names);
      const links = symlinkEntries(
        execFileSync('unzip', ['-Z', archive], { encoding: 'utf8' }),
      );
      if (links.length > 0) {
        throw new Error(
          `Refusing symlink entries in ${assetName}: ${links.join(', ')}`,
        );
      }

      // Staging lives inside prebuilds/ so the final rename never crosses
      // filesystems (runner temp and the workspace can be different mounts).
      const staging = mkdtempSync(path.join(prebuilds, '.staging-'));
      execFileSync('unzip', ['-q', archive, ...patterns, '-d', staging], {
        stdio: 'inherit',
      });
      const stagedLinks = findSymlinks(staging);
      if (stagedLinks.length > 0) {
        throw new Error(
          `Refusing extracted symlinks: ${stagedLinks.join(', ')}`,
        );
      }

      // Replace each destination wholesale so no stale file survives a bump.
      for (const r of roots) {
        const dest = path.join(prebuilds, r);
        rmSync(dest, { recursive: true, force: true });
        renameSync(path.join(staging, r), dest);
      }
      rmSync(staging, { recursive: true, force: true });
    }
  } finally {
    for (const leftover of readdirSync(prebuilds)) {
      if (leftover.startsWith('.staging-')) {
        rmSync(path.join(prebuilds, leftover), {
          recursive: true,
          force: true,
        });
      }
    }
    rmSync(tmp, { recursive: true, force: true });
  }

  console.log(
    `Done. Prebuilds ready under prebuilds/android/bare-kit and ` +
      `prebuilds/ios/BareKit.xcframework (${version}).`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
