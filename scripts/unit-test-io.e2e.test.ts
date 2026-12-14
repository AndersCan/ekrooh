import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vite-plus/test';
import { findUnitTestIo } from './unit-test-io';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Its own titles and expected values quote the scanned patterns. */
const SELF_TEST_FILE = 'scripts/unit-test-io.test.ts';

describe('unit tests do no real disk or process I/O', () => {
  it('finds no unit test that writes files or spawns processes', () => {
    const listed = execFileSync(
      'git',
      ['ls-files', '*.test.ts', '*.test.mjs', '*.test.js'],
      { cwd: ROOT, encoding: 'utf8' },
    );
    const files = listed.split('\n').filter(Boolean);
    const findings = findUnitTestIo(files, {
      readText: (file) => fs.readFileSync(path.join(ROOT, file), 'utf8'),
    });
    expect(
      findings.filter((line) => !line.startsWith(`${SELF_TEST_FILE}:`)),
    ).toEqual([]);
  });
});
