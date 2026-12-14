import { describe, expect, it } from 'vite-plus/test';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

/**
 * Security invariants that write a temp dir and run real processes (bash,
 * git, node). They live apart from security.test.ts, which only reads files.
 */

const ROOT = path.dirname(new URL(import.meta.url).pathname);

/** Workflow model, as in security.test.ts: files are parsed as YAML. */
type Step = {
  name?: string;
  'continue-on-error'?: boolean;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
};
type Job = {
  name?: string;
  uses?: string;
  if?: string;
  needs?: string | string[];
  outputs?: Record<string, string>;
  environment?: unknown;
  permissions?: unknown;
  strategy?: { matrix?: { include?: Record<string, string>[] } };
  steps?: Step[];
};
type Workflow = {
  on?: unknown;
  permissions?: unknown;
  jobs?: Record<string, Job>;
};
type WorkflowFile = { file: string; text: string; wf: Workflow };

/** Every workflow CI runs, plus the deploy templates consumers copy. */
function workflowFiles(): WorkflowFile[] {
  const files: string[] = [];
  for (const dir of ['.github/workflows', 'templates/deploy']) {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      if (/\.ya?ml$/.test(name)) files.push(path.posix.join(dir, name));
    }
  }
  return files.map((file) => {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    return { file, text, wf: parseYaml(text) as Workflow };
  });
}

/** Inputs for one run of the registry check's script. */
interface RunOptions {
  registryIntegrity: string;
}

describe('CI and release invariants (docs/security.md §6)', () => {
  it('release: the registry check runs its script and fails closed', () => {
    const release = workflowFiles().find(
      (w) => w.file === '.github/workflows/release.yml',
    );
    const step = (release?.wf.jobs?.build.steps ?? []).find(
      (s) => s.name === 'The npm version on the registry is this tarball',
    );
    const registryCheck = step?.run ?? '';
    expect(registryCheck).toMatch(/\S/);
    const version = '9.9.9';
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'npm-integrity-'));
    try {
      const bin = path.join(tempDir, 'bin');
      const runner = path.join(tempDir, 'runner');
      fs.mkdirSync(bin);
      fs.mkdirSync(path.join(runner, 'npm'), { recursive: true });
      fs.writeFileSync(
        path.join(runner, 'npm', `ekrooh-bare-${version}.tgz`),
        'packed bytes',
      );
      const local =
        'sha512-' +
        crypto.createHash('sha512').update('packed bytes').digest('base64');
      // Stub npm: STUB_VIEW picks what `npm view ... version` does.
      fs.writeFileSync(
        path.join(bin, 'npm'),
        `#!/bin/sh
case "$*" in
  *dist.integrity*) printf '%s\n' "$STUB_INTEGRITY" ;;
  *" version"*)
    case "$STUB_VIEW" in
      published) printf '%s\n' "$VERSION" ;;
      empty) ;;
      missing) echo 'npm error code E404' >&2; exit 1 ;;
      outage) echo 'npm error code ECONNRESET' >&2; exit 1 ;;
    esac ;;
  *) exit 2 ;;
esac
`,
        { mode: 0o755 },
      );
      const output = path.join(tempDir, 'github-output');
      function run(view: string, options: RunOptions) {
        fs.writeFileSync(output, '');
        return spawnSync('bash', ['-e', '-c', registryCheck], {
          encoding: 'utf8',
          env: {
            PATH: `${bin}:${process.env.PATH}`,
            RUNNER_TEMP: runner,
            VERSION: version,
            STUB_VIEW: view,
            STUB_INTEGRITY: options.registryIntegrity,
            GITHUB_OUTPUT: output,
          },
        });
      }
      function state() {
        return fs.readFileSync(output, 'utf8');
      }

      const missing = run('missing', { registryIntegrity: '' });
      expect(missing.status).toBe(0);
      expect(missing.stdout).toContain('not published yet');
      expect(state()).toBe('state=missing\n');

      const empty = run('empty', { registryIntegrity: '' });
      expect(empty.status).toBe(0);
      expect(empty.stdout).toContain('not published yet');

      const same = run('published', { registryIntegrity: local });
      expect(same.status).toBe(0);
      expect(same.stdout).toContain('identical contents');
      expect(state()).toBe('state=published\n');

      const moved = run('published', { registryIntegrity: 'sha512-other' });
      expect(moved.status).toBe(1);
      expect(moved.stdout).toContain('Bump the version');

      const down = run('outage', { registryIntegrity: '' });
      expect(down.status).toBe(1);
      expect(down.stdout).toContain('something other than 404');
      expect(down.stdout).not.toContain('not published yet');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('security invariants (docs/security.md)', () => {
  it('a rename from code to Markdown is not docs-only', () => {
    /**
     * `git diff` detects renames by default and lists only the new path;
     * changed-code.mjs passes --no-renames so the old path counts too.
     */
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changed-code-'));
    function git(...args: string[]) {
      return execFileSync(
        'git',
        [
          '-c',
          'user.name=t',
          '-c',
          'user.email=t@t',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        {
          cwd: dir,
          encoding: 'utf8',
        },
      ).trim();
    }
    const script = path.join(ROOT, '.github/scripts/changed-code.mjs');
    function run(env: Record<string, string>) {
      return execFileSync(process.execPath, [script], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', ...env },
      });
    }
    try {
      git('init', '-q');
      fs.writeFileSync(
        path.join(dir, 'Host.swift'),
        'let a = 1\nlet b = 2\nlet c = 3\n',
      );
      git('add', '.');
      git('commit', '-qm', 'code');
      const base = git('rev-parse', 'HEAD');
      git('mv', 'Host.swift', 'Host.md');
      git('commit', '-qm', 'rename');
      expect(run({ GITHUB_EVENT_NAME: 'push', BEFORE_SHA: base })).toMatch(
        /^code=true$/m,
      );
      expect(run({ GITHUB_EVENT_NAME: 'pull_request' })).toMatch(
        /^code=true$/m,
      );
      expect(
        run({ GITHUB_EVENT_NAME: 'merge_group', MERGE_GROUP_BASE_SHA: base }),
      ).toMatch(/^code=true$/m);
      // Control: a pure docs change is skipped.
      const docsBase = git('rev-parse', 'HEAD');
      fs.writeFileSync(path.join(dir, 'Host.md'), 'docs\n');
      git('commit', '-qam', 'docs');
      expect(run({ GITHUB_EVENT_NAME: 'push', BEFORE_SHA: docsBase })).toMatch(
        /^code=false$/m,
      );
      expect(
        run({
          GITHUB_EVENT_NAME: 'merge_group',
          MERGE_GROUP_BASE_SHA: docsBase,
        }),
      ).toMatch(/^code=false$/m);
      // No base sha: fail-safe, run everything.
      expect(run({ GITHUB_EVENT_NAME: 'merge_group' })).toMatch(/^code=true$/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
