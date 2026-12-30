import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';

const XCFRAMEWORK = 'BareKit.xcframework';

/**
 * relative path → sha256, 'dir', or 'symlink -> <target>' for every entry
 * under dir. Symlink targets are compared, so a re-pointed link is a diff.
 */
export function tree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  function walk(rel: string): void {
    for (const name of readdirSync(path.join(dir, rel)).sort()) {
      const child = path.posix.join(rel, name);
      const abs = path.join(dir, child);
      const stat = lstatSync(abs);
      if (stat.isSymbolicLink()) {
        out.set(child, `symlink -> ${readlinkSync(abs)}`);
      } else if (stat.isDirectory()) {
        out.set(child, 'dir');
        walk(child);
      } else {
        out.set(
          child,
          createHash('sha256').update(readFileSync(abs)).digest('hex'),
        );
      }
    }
  }
  walk('');
  return out;
}

/**
 * Differences between the SwiftPM zip's unpacked folder and the verified
 * prebuild. The zip holds `BareKit.xcframework/` at its root, so the prebuild
 * entries are compared under that prefix. Empty list: no difference.
 */
export function spmDiffs(expectedDir: string, unpackedDir: string): string[] {
  const want = new Map<string, string>([[XCFRAMEWORK, 'dir']]);
  for (const [rel, hash] of tree(expectedDir)) {
    want.set(path.posix.join(XCFRAMEWORK, rel), hash);
  }
  const got = tree(unpackedDir);
  const diffs: string[] = [];
  for (const [entry, hash] of want) {
    if (got.get(entry) !== hash) diffs.push(`differs or missing: ${entry}`);
  }
  for (const entry of got.keys()) {
    if (!want.has(entry)) diffs.push(`extra in spm zip: ${entry}`);
  }
  return diffs;
}
