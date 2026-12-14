#!/usr/bin/env node
/**
 * Drops from an npm lockfile (v3) every package that only a left-out
 * workspace needs, so the required vuln scan covers what the other
 * workspaces and the root install. Run in CI on a throwaway checkout:
 *   node scripts/vuln-scan/lockfile-without.ts package-lock.json apps/docs
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

type DepField =
  | 'dependencies'
  | 'optionalDependencies'
  | 'peerDependencies'
  | 'devDependencies';

const DEP_FIELDS: DepField[] = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'devDependencies',
];

type PackageEntry = {
  link?: boolean;
  resolved?: string;
  version?: string;
  workspaces?: string[];
} & Partial<Record<DepField, Record<string, string>>>;

interface Lockfile {
  packages: Record<string, PackageEntry>;
  [field: string]: unknown;
}

/**
 * The lockfile key Node resolves `name` to from the package at `from`.
 */
function resolveKey(
  packages: Record<string, PackageEntry>,
  options: ResolveKeyOptions,
): string | undefined {
  let dir = options.from;
  for (;;) {
    const key =
      dir === ''
        ? `node_modules/${options.name}`
        : `${dir}/node_modules/${options.name}`;
    if (key in packages) return key;
    if (dir === '') return undefined;
    const cut = dir.lastIndexOf('/node_modules/');
    dir = cut === -1 ? '' : dir.slice(0, cut);
  }
}

interface PruneOptions {
  /** Workspace path to leave out, e.g. `apps/docs`. */
  without: string;
}

interface ResolveKeyOptions {
  from: string;
  name: string;
}

/**
 * A copy of `lock` holding only the packages the root and the other
 * workspaces reach.
 */
export function lockfileWithout(
  lock: Lockfile,
  options: PruneOptions,
): Lockfile {
  const { packages } = lock;
  function isLeftOut(key: string) {
    return key === options.without;
  }
  const queue = Object.keys(packages).filter(
    (key) => !key.includes('node_modules/') && !isLeftOut(key),
  );
  const kept = new Set(queue);
  for (let from = queue.pop(); from !== undefined; from = queue.pop()) {
    const entry = packages[from];
    const target = entry.link === true ? String(entry.resolved) : undefined;
    if (target !== undefined) {
      const unwanted =
        isLeftOut(target) || kept.has(target) || !(target in packages);
      if (unwanted) continue;
      kept.add(target);
      queue.push(target);
      continue;
    }
    for (const field of DEP_FIELDS) {
      for (const name of Object.keys(entry[field] ?? {})) {
        const key = resolveKey(packages, { from, name });
        if (key === undefined || kept.has(key)) continue;
        kept.add(key);
        queue.push(key);
      }
    }
  }
  const pruned = Object.fromEntries(
    Object.entries(packages).filter(([key]) => kept.has(key)),
  );
  return { ...lock, packages: pruned };
}

/** CLI: rewrites the lockfile named on the command line in place. */
function main() {
  const [file, without] = process.argv.slice(2);
  if (file === undefined || without === undefined) {
    console.error('usage: lockfile-without.ts <package-lock.json> <workspace>');
    process.exit(2);
  }
  const lock: Lockfile = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!(without in lock.packages)) {
    console.error(`${file} has no workspace ${without}`);
    process.exit(1);
  }
  const pruned = lockfileWithout(lock, { without });
  const before = Object.keys(lock.packages).length;
  const dropped = before - Object.keys(pruned.packages).length - 1;
  const text = JSON.stringify(pruned, undefined, 2);
  fs.writeFileSync(file, `${text}\n`);
  console.log(
    `${file}: left out ${without} and ${dropped} packages only it needs`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
