import { describe, expect, it } from 'vite-plus/test';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWorkflow, type Workflow } from './test/parse-workflow';
import { processEnv } from './scripts/env';
import { spmDiffs } from './.github/scripts/spm-diff.ts';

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

describe('the pathname check: no script reads a file address through URL.pathname', () => {
  /** A file name the check reads. */
  function isScriptFile(name: string): boolean {
    return /\.([cm]?[jt]sx?|mdx|astro)$/.test(name);
  }

  /** `import.meta`, also with spaces or line breaks around the dot. */
  const IMPORT_META = /\bimport\s*\.\s*meta\b/;

  /**
   * The text with its comments blanked. A `//` counts only after a space, so
   * a URL such as `'http://x'` keeps the text after it.
   */
  function blankComments(text: string): string {
    let out = '';
    let rest = text;
    for (let start = rest.indexOf('/*'); start >= 0;) {
      out += rest.slice(0, start) + ' ';
      const end = rest.indexOf('*/', start + 2);
      rest = end < 0 ? '' : rest.slice(end + 2);
      start = rest.indexOf('/*');
    }
    const lines = (out + rest).split('\n');
    const kept = lines.map((line) => line.replace(/(^|\s)\/\/.*$/, '$1'));
    return kept.join('\n');
  }

  /** The arguments of a call, from the text that follows its `(`. */
  function callArguments(text: string): string {
    let depth = 1;
    let end = 0;
    while (end < text.length && depth > 0) {
      if (text[end] === '(') depth++;
      else if (text[end] === ')') depth--;
      end++;
    }
    return text.slice(0, end - 1);
  }

  /**
   * True when the text builds a URL whose base is not written out. The base is
   * the last argument; `'http://localhost'` is written out, a variable is not,
   * since it may hold an `import.meta.url` read in another file.
   */
  function buildsUnknownUrl(text: string): boolean {
    const calls = text.matchAll(/\b(?:new\s+(?:\w+\.)?URL|URL\.parse)\s*\(/g);
    return [...calls].some((call) => {
      const args = callArguments(text.slice(call.index + call[0].length));
      return !/(["'`])[a-z][a-z\d+.-]*:[^"'`]*\1[\s,]*$/i.test(args);
    });
  }

  /**
   * True when the text holds `pathname` beside `import.meta` or beside a URL
   * built from an address that is not written out. Rewrite the `pathname` line
   * of a file listed wrongly.
   */
  function mayReadFilePathname(text: string): boolean {
    if (!/\bpathname\b/.test(text)) return false;
    const code = blankComments(text);
    return IMPORT_META.test(code) || buildsUnknownUrl(code);
  }

  /**
   * The files under `root` the check lists. Git names them, so a committed
   * file is read in any folder and ignored build output is not. Git does not
   * follow a link to a folder, so the link itself is listed.
   */
  function pathnameOffenders(root: string): string[] {
    const listed = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    return listed.split('\0').filter((file) => {
      // Skipped because this file quotes the patterns, and a worktree may link node_modules.
      if (['', 'security.e2e.test.ts'].includes(file)) return false;
      if (path.basename(file) === 'node_modules') return false;
      const stat = fs.statSync(path.join(root, file), {
        throwIfNoEntry: false,
      });
      // A trailing slash is a nested checkout, not a link.
      if (stat?.isDirectory()) return !file.endsWith('/');
      if (!stat || !isScriptFile(file)) return false;
      return mayReadFilePathname(
        fs.readFileSync(path.join(root, file), 'utf8'),
      );
    });
  }

  it('reads every script type', () => {
    const types = 'ts tsx js jsx mts mjs cts cjs mdx astro md'.split(' ');
    expect(types.filter((type) => !isScriptFile(`a.${type}`))).toEqual(['md']);
  });

  it('sees every form of import.meta.url', () => {
    const reads = [
      'new URL(import.meta.url).pathname',
      'new URL(import.meta?.["url"]).pathname',
      'const { url } = import.meta;\nnew URL(url).pathname',
      'new URL((import.meta)?.url).pathname',
      'new URL(import.meta /* base */ ?.url).pathname',
      'const meta = import.meta;\nnew URL(meta.url).pathname',
      'const { pathname } = Object(import /* base */ .meta.url)',
      'const { pathname } = Object(import\n.meta.url)',
      'const { pathname } = Object(import. // base\nmeta.url)',
    ];
    expect(reads.filter((read) => !mayReadFilePathname(read))).toEqual([]);
    expect(mayReadFilePathname('fileURLToPath(import.meta.url)')).toBe(false);
  });

  it('sees a pathname read from an address that is not written out', () => {
    const unknown = [
      "import { base } from './base.ts';\nnew URL(base).pathname",
      "const { pathname } = new URL('./a', base);",
      'URL.parse(base)?.pathname',
      'new URL(String(base)).pathname',
    ];
    expect(unknown.filter((read) => !mayReadFilePathname(read))).toEqual([]);
    const known = [
      "new URL('https://app.example/a').pathname",
      "new URL(request.url, 'http://localhost').pathname",
      'new URL(`http://${host}/a`).pathname',
      'location.pathname',
      'new URL(base).href',
    ];
    expect(known.filter(mayReadFilePathname)).toEqual([]);
  });

  it('lists a committed file in a nested dist folder, and a linked folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathname-'));
    try {
      const read = 'new URL(import.meta.url).pathname;\n';
      for (const folder of ['scripts/dist', 'dist']) {
        fs.mkdirSync(path.join(dir, folder), { recursive: true });
        fs.writeFileSync(path.join(dir, folder, 'bad.mts'), read);
      }
      fs.writeFileSync(path.join(dir, '.gitignore'), 'dist/\n');
      fs.symlinkSync('dist', path.join(dir, 'scripts/linked'));
      execFileSync('git', ['init', '-q'], { cwd: dir });
      execFileSync('git', ['add', '-f', 'scripts'], { cwd: dir });
      expect(pathnameOffenders(dir)).toEqual([
        'scripts/dist/bad.mts',
        'scripts/linked',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('this repo has none', () => {
    // pathname keeps %20 and %C3%A9 escapes, so a checkout in such a folder breaks.
    expect(pathnameOffenders(ROOT)).toEqual([]);
  });
});

describe('SwiftPM zip is the verified prebuild (verify-spm-binary)', () => {
  /** A temp dir with a prebuild at expected/ and an unpacked zip at unpacked/. */
  function fixture(): { root: string; expected: string; unpacked: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spm-diff-'));
    const expected = path.join(root, 'expected');
    const unpacked = path.join(root, 'unpacked');
    fs.mkdirSync(path.join(expected, 'ios-arm64'), { recursive: true });
    fs.mkdirSync(path.join(unpacked, 'BareKit.xcframework', 'ios-arm64'), {
      recursive: true,
    });
    for (const dir of [expected, path.join(unpacked, 'BareKit.xcframework')]) {
      fs.writeFileSync(path.join(dir, 'Info.plist'), 'plist');
      fs.writeFileSync(path.join(dir, 'ios-arm64', 'BareKit'), 'binary');
    }
    return { root, expected, unpacked };
  }

  it('gives no difference when the zip holds the same content', () => {
    const { root, expected, unpacked } = fixture();
    try {
      expect(spmDiffs(expected, unpacked)).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a changed file that keeps its path and size', () => {
    const { root, expected, unpacked } = fixture();
    try {
      fs.writeFileSync(
        path.join(unpacked, 'BareKit.xcframework', 'Info.plist'),
        'PLIST',
      );
      expect(spmDiffs(expected, unpacked)).toEqual([
        'differs or missing: BareKit.xcframework/Info.plist',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a file whose bytes match but whose permission bits differ', () => {
    const { root, expected, unpacked } = fixture();
    try {
      fs.chmodSync(
        path.join(unpacked, 'BareKit.xcframework', 'Info.plist'),
        0o777,
      );
      expect(spmDiffs(expected, unpacked)).toEqual([
        'differs or missing: BareKit.xcframework/Info.plist',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a file that differs only in its setuid, setgid or sticky bit', () => {
    const { root, expected, unpacked } = fixture();
    try {
      const plist = path.join('BareKit.xcframework', 'Info.plist');
      fs.chmodSync(path.join(expected, 'Info.plist'), 0o755);
      for (const mode of [0o4755, 0o2755, 0o1755]) {
        fs.chmodSync(path.join(unpacked, plist), mode);
        expect(spmDiffs(expected, unpacked)).toEqual([
          'differs or missing: BareKit.xcframework/Info.plist',
        ]);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a symlink at the xcframework root, which the walk would follow', () => {
    const { root, expected, unpacked } = fixture();
    try {
      const xcframework = path.join(unpacked, 'BareKit.xcframework');
      fs.renameSync(xcframework, path.join(root, 'alt'));
      fs.symlinkSync(path.join(root, 'alt'), xcframework);
      expect(spmDiffs(expected, unpacked)).toEqual([
        'differs or missing: BareKit.xcframework',
        'differs or missing: BareKit.xcframework/Info.plist',
        'differs or missing: BareKit.xcframework/ios-arm64',
        'differs or missing: BareKit.xcframework/ios-arm64/BareKit',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports an extra top-level xcframework in the zip', () => {
    const { root, expected, unpacked } = fixture();
    try {
      const stray = path.join(unpacked, 'Stray.xcframework');
      fs.mkdirSync(stray);
      fs.writeFileSync(path.join(stray, 'Info.plist'), 'plist');
      expect(spmDiffs(expected, unpacked)).toEqual([
        'extra in spm zip: Stray.xcframework',
        'extra in spm zip: Stray.xcframework/Info.plist',
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
