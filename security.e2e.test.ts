import { describe, expect, it } from 'vite-plus/test';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWorkflow, type Workflow } from './test/parse-workflow';
import { processEnv } from './scripts/env';

/**
 * Security invariants that write a temp dir and run real processes (bash,
 * git, node). They live apart from security.test.ts, which only reads files.
 */

const ROOT = path.dirname(fileURLToPath(import.meta.url));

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
    return { file, text, wf: parseWorkflow(text) };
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
            PATH: `${bin}:${processEnv.PATH}`,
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
      expect({
        status: missing.status,
        saysNotPublished: missing.stdout.includes('not published yet'),
        state: state(),
      }).toEqual({
        status: 0,
        saysNotPublished: true,
        state: 'state=missing\n',
      });

      const empty = run('empty', { registryIntegrity: '' });
      expect({
        status: empty.status,
        saysNotPublished: empty.stdout.includes('not published yet'),
      }).toEqual({ status: 0, saysNotPublished: true });

      const same = run('published', { registryIntegrity: local });
      expect({
        status: same.status,
        identical: same.stdout.includes('identical contents'),
        state: state(),
      }).toEqual({ status: 0, identical: true, state: 'state=published\n' });

      const moved = run('published', { registryIntegrity: 'sha512-other' });
      expect({
        status: moved.status,
        bump: moved.stdout.includes('Bump the version'),
      }).toEqual({ status: 1, bump: true });

      const down = run('outage', { registryIntegrity: '' });
      expect({
        status: down.status,
        outage: down.stdout.includes('something other than 404'),
        notPublished: down.stdout.includes('not published yet'),
      }).toEqual({ status: 1, outage: true, notPublished: false });
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('a rename from code to Markdown is not docs-only; accented docs paths are', () => {
    /**
     * `git diff` detects renames by default and lists only the new path;
     * changed-code.ts passes --no-renames so the old path counts too.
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
    const script = path.join(ROOT, '.github/scripts/changed-code.ts');
    function run(env: Record<string, string>) {
      return execFileSync(process.execPath, [script], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: processEnv.PATH ?? '', ...env },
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
      // Git quotes non-ASCII paths unless -z; a quoted name never matches docs/.
      const accentBase = git('rev-parse', 'HEAD');
      fs.mkdirSync(path.join(dir, 'docs'));
      fs.writeFileSync(path.join(dir, 'docs', 'café.txt'), 'notes\n');
      git('add', '.');
      git('commit', '-qm', 'accented docs');
      expect(
        run({ GITHUB_EVENT_NAME: 'push', BEFORE_SHA: accentBase }),
      ).toMatch(/^code=false$/m);
      // HEAD^1 is accentBase here, so the pull request diff is the same file.
      expect(run({ GITHUB_EVENT_NAME: 'pull_request' })).toMatch(
        /^code=false$/m,
      );
      expect(
        run({
          GITHUB_EVENT_NAME: 'merge_group',
          MERGE_GROUP_BASE_SHA: accentBase,
        }),
      ).toMatch(/^code=false$/m);
      // No base sha: fail-safe, run everything.
      expect(run({ GITHUB_EVENT_NAME: 'merge_group' })).toMatch(/^code=true$/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
