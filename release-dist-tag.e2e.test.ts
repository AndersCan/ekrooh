import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';

/**
 * The dist-tag rule lives inline in the `tag` job of release.yml. Pull the
 * node program out of that workflow and run it, so the test checks the shipped
 * text rather than a copy.
 */
const workflow = fs.readFileSync(
  path.join(__dirname, '.github/workflows/release.yml'),
  'utf8',
);
const line = workflow.split('\n').find((l) => l.includes('DIST_TAG=$(node -e'));
const program = /node -e '([^']+)'/.exec(line ?? '')?.[1];

function distTag(version: string): string {
  return execFileSync('node', ['-e', program ?? '', version], {
    encoding: 'utf8',
  });
}

describe('release.yml dist-tag', () => {
  it('finds the inline node program', () => {
    expect(program).toBeDefined();
  });

  it.each([
    ['0.1.0', 'latest'],
    ['0.1.0-beta.1', 'beta'],
    ['0.1.0-alpha.2', 'alpha'],
    ['0.1.0-rc.1', 'rc'],
    ['0.1.0-beta', 'beta'],
  ])('maps %s to %s', (version, tag) => {
    expect(distTag(version)).toBe(tag);
  });

  it.each(['0.1.0-RC.1', '0.1.0-1', '0.1.0-2026.12', '0.1.0-beta2'])(
    'rejects %s instead of falling back to latest',
    (version) => {
      expect(() => distTag(version)).toThrow('Command failed');
    },
  );
});
