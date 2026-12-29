import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vite-plus/test';
import { parse as parseYaml } from 'yaml';

/**
 * Runs the kotlin CodeQL "Install Android NDK" step's script for real, with a
 * stub sdkmanager on PATH. Writes temp files and spawns bash, so it lives in
 * an e2e file rather than a unit test.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type Step = { name?: string; run?: string };
type CodeqlDoc = { jobs?: Record<string, { steps?: Step[] }> };

function ndkStepScript(): string {
  const text = fs.readFileSync(
    path.join(ROOT, '.github/workflows/codeql.yml'),
    'utf8',
  );
  const doc = parseYaml(text) as CodeqlDoc;
  const steps = Object.values(doc.jobs ?? {}).flatMap((job) => job.steps ?? []);
  const script = steps.find(
    (s) => s.name === 'Install Android NDK (kotlin)',
  )?.run;
  if (typeof script !== 'string') {
    throw new Error('NDK step has no run script');
  }
  return script;
}

describe('kotlin CodeQL NDK step', () => {
  it('runs one sdkmanager attempt and fails fast when the tool is missing', () => {
    const script = ndkStepScript();

    /**
     * Runs the script with a stub sdkmanager that logs each call and exits
     * with `status`. Returns the exit code and the number of calls.
     */
    interface StubOptions {
      dir: string;
      status: number;
    }
    function runWithStub(options: StubOptions) {
      const { dir, status } = options;
      const log = path.join(dir, 'calls.log');
      fs.writeFileSync(
        path.join(dir, 'sdkmanager'),
        `#!/bin/sh\necho call >> "${log}"\nexit ${status}\n`,
      );
      fs.chmodSync(path.join(dir, 'sdkmanager'), 0o755);
      const result = spawnSync('/bin/bash', ['-e', '-c', script], {
        env: { PATH: `${dir}:/usr/bin:/bin` },
        encoding: 'utf8',
      });
      const calls = fs.existsSync(log)
        ? fs.readFileSync(log, 'utf8').trim().split('\n').length
        : 0;
      return { code: result.status, calls };
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeql-ndk-'));
    try {
      expect(runWithStub({ dir, status: 0 })).toEqual({ code: 0, calls: 1 });
      fs.rmSync(path.join(dir, 'calls.log'), { force: true });
      expect(runWithStub({ dir, status: 1 })).toEqual({ code: 1, calls: 1 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'codeql-ndk-empty-'));
    try {
      const result = spawnSync('/bin/bash', ['-e', '-c', script], {
        env: { PATH: empty },
        encoding: 'utf8',
      });
      expect({ code: result.status, stderr: result.stderr }).toEqual({
        code: 1,
        stderr: 'sdkmanager not on PATH\n',
      });
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});
