import { describe, expect, it } from 'vite-plus/test';
import { findUnitTestIo, isUnitTestFile } from './unit-test-io';

/**
 * The pattern words are assembled with join so this file does not flag
 * itself when the guard scans the repo.
 */
const MKDTEMP_CALL = ['mk', 'dtemp'].join('');
const TMPDIR_CALL = ['tmp', 'dir('].join('');
const HOMEDIR_CALL = ['home', 'dir('].join('');
const CHILD_PROCESS_IMPORT = ['from ', "'node:child", "_process'"].join('');
const BARE_CHILD_PROCESS = ['child', '_process'].join('');
const BARE_SUBPROCESS = ['bare-', 'subprocess'].join('');

function fakeReader(files: Record<string, string>) {
  const store = new Map(Object.entries(files));
  return (path: string): string => {
    const text = store.get(path);
    if (text === undefined) throw new Error(`no fake file ${path}`);
    return text;
  };
}

describe('findUnitTestIo', () => {
  it('flags a new temp folder in a unit test', () => {
    const readText = fakeReader({ 'a/x.test.ts': `fs.${MKDTEMP_CALL}(p)` });
    expect(findUnitTestIo(['a/x.test.ts'], { readText })).toEqual([
      'a/x.test.ts: temp folder',
    ]);
  });

  it('flags the temp dir in a unit test', () => {
    const readText = fakeReader({ 'a/x.test.mjs': `os.${TMPDIR_CALL})` });
    expect(findUnitTestIo(['a/x.test.mjs'], { readText })).toEqual([
      'a/x.test.mjs: temp dir',
    ]);
  });

  it('flags the home dir in a unit test', () => {
    const readText = fakeReader({ 'a/x.test.js': `os.${HOMEDIR_CALL})` });
    expect(findUnitTestIo(['a/x.test.js'], { readText })).toEqual([
      'a/x.test.js: home dir',
    ]);
  });

  it('flags a static or dynamic child_process import, with or without the node: prefix', () => {
    const readText = fakeReader({
      'a/x.test.ts': `import { execFileSync } ${CHILD_PROCESS_IMPORT};`,
      'b/y.test.ts': `import { spawn } from '${BARE_CHILD_PROCESS}';`,
      'c/z.test.ts': `const run = await import('node:${BARE_CHILD_PROCESS}');`,
    });
    expect(
      findUnitTestIo(['a/x.test.ts', 'b/y.test.ts', 'c/z.test.ts'], {
        readText,
      }),
    ).toEqual([
      'a/x.test.ts: child_process import',
      'b/y.test.ts: child_process import',
      'c/z.test.ts: child_process import',
    ]);
  });

  it('flags a bare subprocess import', () => {
    const readText = fakeReader({
      'a/x.test.ts': `import run from '${BARE_SUBPROCESS}';`,
    });
    expect(findUnitTestIo(['a/x.test.ts'], { readText })).toEqual([
      `a/x.test.ts: bare subprocess`,
    ]);
  });

  it('skips e2e test files and files under an e2e folder', () => {
    const readText = fakeReader({
      'a/x.e2e.test.ts': `fs.${MKDTEMP_CALL}(p)`,
      'e2e/y.test.ts': `fs.${MKDTEMP_CALL}(p)`,
      'pkg/e2e/z.test.mjs': `os.${TMPDIR_CALL})`,
      'apps/x/e2e/y.test.ts': `fs.${MKDTEMP_CALL}(p)`,
    });
    expect(
      findUnitTestIo(
        [
          'a/x.e2e.test.ts',
          'e2e/y.test.ts',
          'pkg/e2e/z.test.mjs',
          'apps/x/e2e/y.test.ts',
        ],
        { readText },
      ),
    ).toEqual([]);
  });

  it('ignores files that are not unit test files', () => {
    const readText = fakeReader({ 'a/x.ts': `fs.${MKDTEMP_CALL}(p)` });
    expect(findUnitTestIo(['a/x.ts'], { readText })).toEqual([]);
  });

  it('gives an empty list for a clean unit test', () => {
    const readText = fakeReader({
      'a/x.test.ts': `import { it } from 'vite-plus/test';\nit('adds', () => {});`,
    });
    expect(findUnitTestIo(['a/x.test.ts'], { readText })).toEqual([]);
  });

  it('returns findings sorted and reports every pattern in one file', () => {
    const readText = fakeReader({
      'b/x.test.ts': `${BARE_SUBPROCESS} ${HOMEDIR_CALL})`,
      'a/x.test.ts': `fs.${MKDTEMP_CALL}(p)`,
    });
    expect(
      findUnitTestIo(['b/x.test.ts', 'a/x.test.ts'], { readText }),
    ).toEqual([
      'a/x.test.ts: temp folder',
      'b/x.test.ts: bare subprocess',
      'b/x.test.ts: home dir',
    ]);
  });

  it('isUnitTestFile matches only plain unit test paths', () => {
    expect(isUnitTestFile('core/a.test.ts')).toBe(true);
    expect(isUnitTestFile('core/a.test.mjs')).toBe(true);
    expect(isUnitTestFile('core/a.e2e.test.ts')).toBe(false);
    expect(isUnitTestFile('e2e/a.test.ts')).toBe(false);
  });
});
