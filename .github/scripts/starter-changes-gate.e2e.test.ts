/**
 * Run: node --test .github/scripts/starter-changes-gate.e2e.test.ts. Runs the starter workflow's `changes` gate on fixture commits, and checks both triggers list e2e/package.json.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const workflow = fs.readFileSync(
  new URL('../workflows/starter.yml', import.meta.url),
  'utf8',
);

/**
 * The `run:` script of the `diff` step. Its lines are indented 10 spaces in the YAML.
 * @returns {string}
 */
function gateScript() {
  const lines = workflow.slice(workflow.indexOf('- name: diff')).split('\n');
  const run = lines.findIndex((line) => line.trim() === 'run: |');
  assert.notEqual(run, -1, 'the diff step has no run block');
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== '' && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
}

/**
 * The text of one trigger (`push` or `pull_request`) under `on:`.
 * @param {string} event
 * @returns {string}
 */
function triggerSection(event: string): string {
  const onBlock = workflow.slice(
    workflow.indexOf('\non:') + 1,
    workflow.indexOf('\njobs:'),
  );
  const section = onBlock
    .split(/\n(?=  \S)/)
    .find((part) => part.startsWith(`  ${event}:`));
  assert.ok(section, `missing the ${event} trigger`);
  return section;
}

/**
 * The entries under one trigger's `paths:` key. `paths-ignore:` entries are left out.
 * @param {string} event
 * @returns {string}
 */
function triggerPaths(event: string): string {
  const lines = triggerSection(event).split('\n');
  const start = lines.indexOf('    paths:');
  assert.notEqual(start, -1, `${event}: no paths key`);
  const entries = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {4}\S/.test(line)) break;
    entries.push(line);
  }
  return entries.join('\n');
}

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.test',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.test',
};

const BASE_FILES = [
  'e2e/package.json',
  'package.json',
  'package-lock.json',
  'examples/vote/app.txt',
  'README.md',
];

interface WriteOptions {
  file: string;
  text: string;
}

/**
 * @param {string} dir
 * @param {WriteOptions} options
 */
function write(dir: string, options: WriteOptions): void {
  fs.mkdirSync(path.dirname(path.join(dir, options.file)), { recursive: true });
  fs.writeFileSync(path.join(dir, options.file), options.text);
}

interface RunGateOptions {
  /** Files the head commit rewrites. Omitted: one commit only. */
  changed?: string[];
}

/**
 * Base commit with every file, then a head commit rewriting `changed`. Runs the gate
 * as GitHub does (`bash -e`) and returns its `starter` output.
 * @param {string} event
 * @param {RunGateOptions} options
 * @returns {string}
 */
function runGate(event: string, options: RunGateOptions): string {
  return runGateOutputs(event, options).starter;
}

/**
 * Like runGate, but returns every output the gate writes (`starter` and `web`).
 * @param {string} event
 * @param {RunGateOptions} options
 * @returns {Record<string, string>}
 */
function runGateOutputs(
  event: string,
  options: RunGateOptions,
): Record<string, string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-gate-'));
  try {
    return runGateIn(root, { event, changed: options.changed });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

interface RunGateInOptions {
  event: string;
  /** Files the head commit rewrites. Omitted: one commit only. */
  changed?: string[];
}

/**
 * @param {string} root
 * @param {RunGateInOptions} options
 * @returns {Record<string, string>}
 */
function runGateIn(
  root: string,
  options: RunGateInOptions,
): Record<string, string> {
  const { event } = options;
  const dir = path.join(root, 'repo');
  fs.mkdirSync(dir);
  function git(...args: string[]) {
    return execFileSync('git', args, { cwd: dir, env: gitEnv, stdio: 'pipe' });
  }

  git('init', '-q');
  for (const file of BASE_FILES) write(dir, { file, text: 'base\n' });
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  if (options.changed !== undefined) {
    for (const file of options.changed) write(dir, { file, text: 'changed\n' });
    git('add', '-A');
    git('commit', '-q', '-m', 'head');
  }

  const output = path.join(root, 'github-output');
  fs.writeFileSync(output, '');
  execFileSync('bash', ['-e', '-c', gateScript()], {
    cwd: dir,
    env: { ...gitEnv, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output },
    stdio: 'pipe',
  });
  const outputs = Object.fromEntries(
    [...fs.readFileSync(output, 'utf8').matchAll(/^(\w+)=(true|false)$/gm)].map(
      (match) => [match[1], match[2]],
    ),
  );
  assert.ok(outputs.starter, 'the gate wrote no starter output');
  assert.ok(outputs.web, 'the gate wrote no web output');
  return outputs;
}

test('a pull request that changes e2e/package.json runs the starter jobs', () => {
  assert.equal(
    runGate('pull_request', { changed: ['e2e/package.json'] }),
    'true',
  );
});

test('a pull request that changes the Android main activity test runs the starter jobs', () => {
  assert.equal(
    runGate('pull_request', {
      changed: ['.github/scripts/starter-android-main-activity.test.ts'],
    }),
    'true',
  );
});

test('a pull request that changes the root package.json runs the starter jobs', () => {
  assert.equal(runGate('pull_request', { changed: ['package.json'] }), 'true');
});

test('a pull request that changes the root package-lock.json runs the starter jobs', () => {
  assert.equal(
    runGate('pull_request', { changed: ['package-lock.json'] }),
    'true',
  );
});

test('a pull request that changes only an unrelated file skips the starter jobs', () => {
  assert.equal(runGate('pull_request', { changed: ['README.md'] }), 'false');
});

test('a push always runs the starter jobs', () => {
  assert.equal(runGate('push', { changed: ['README.md'] }), 'true');
});

test('a git error (no parent commit) falls through to true for both outputs', () => {
  assert.deepEqual(runGateOutputs('pull_request', {}), {
    starter: 'true',
    web: 'true',
  });
});

test('runGate removes its fixture directory', () => {
  const before = fs
    .readdirSync(os.tmpdir())
    .filter((name) => name.startsWith('starter-gate-'));
  runGate('pull_request', { changed: ['README.md'] });
  const after = fs
    .readdirSync(os.tmpdir())
    .filter((name) => name.startsWith('starter-gate-'));
  assert.deepEqual(after, before);
});

test('the push trigger lists e2e/package.json', () => {
  assert.match(triggerPaths('push'), /^ {6}- e2e\/package\.json$/m);
});

test('the push trigger lists the root package.json and package-lock.json', () => {
  assert.match(triggerPaths('push'), /^ {6}- package\.json$/m);
  assert.match(triggerPaths('push'), /^ {6}- package-lock\.json$/m);
});

test('the push trigger lists the Playwright install script', () => {
  assert.match(
    triggerPaths('push'),
    /^ {6}- scripts\/playwright-local-browsers\.ts$/m,
  );
});

test('the pull_request trigger has no paths filter, so every pull request starts the workflow', () => {
  assert.doesNotMatch(triggerSection('pull_request'), /^ {4}paths:/m);
});

test('a pull request that changes README.md skips the web job too', () => {
  assert.deepEqual(runGateOutputs('pull_request', { changed: ['README.md'] }), {
    starter: 'false',
    web: 'false',
  });
});

test('a pull request that changes core/x.ts, vite.config.js or tsconfig.json runs only the web job', () => {
  // tsconfig.json sets the .d.mts output of the packed package (pack.dts).
  for (const file of ['core/x.ts', 'vite.config.js', 'tsconfig.json']) {
    assert.deepEqual(
      runGateOutputs('pull_request', { changed: [file] }),
      {
        starter: 'false',
        web: 'true',
      },
      file,
    );
  }
});

test('a pull request that changes the Playwright install script runs only the web job', () => {
  // The web job installs Chromium through this script.
  assert.deepEqual(
    runGateOutputs('pull_request', {
      changed: ['scripts/playwright-local-browsers.ts'],
    }),
    {
      starter: 'false',
      web: 'true',
    },
  );
});

test('a pull request that changes e2e/package.json runs the starter and web jobs', () => {
  assert.deepEqual(
    runGateOutputs('pull_request', { changed: ['e2e/package.json'] }),
    {
      starter: 'true',
      web: 'true',
    },
  );
});

/** Root `npm ci` installs every workspace, so their manifests are starter inputs. */
const WORKSPACE_MANIFESTS = [
  'examples/web/package.json',
  'examples/consumer-basic/package.json',
  'apps/docs/package.json',
];

test('a pull request that changes a workspace package.json runs the starter jobs', () => {
  for (const file of WORKSPACE_MANIFESTS) {
    assert.equal(runGate('pull_request', { changed: [file] }), 'true', file);
  }
});

test('the push trigger lists the workspace manifests', () => {
  const section = triggerSection('push');
  for (const entry of [
    'examples/web/package.json',
    'examples/consumer-basic/package.json',
    "'apps/*/package.json'",
  ]) {
    assert.ok(section.split('\n').includes(`      - ${entry}`), entry);
  }
});

/**
 * Strips the YAML/shell quotes around one path.
 * @param {string} entry
 * @returns {string}
 */
function unquote(entry: string): string {
  return entry.replace(/^'(.*)'$/, '$1');
}

/**
 * The pathspecs one gate line passes after `git diff --quiet HEAD^1 HEAD --`, one
 * array per line (starter, then web).
 * @returns {string[][]}
 */
function gateLines(): string[][] {
  const lines = gateScript()
    .split('\n')
    .filter((text) => text.includes('git diff --quiet'));
  assert.ok(
    lines.length >= 2,
    'the gate needs a starter and a web git diff line',
  );
  return lines.map((line) => {
    const tail = line.slice(line.indexOf(' -- ') + 4).replace(/;.*$/, '');
    return tail.trim().split(/\s+/).map(unquote);
  });
}

/**
 * The `paths:` entries of one trigger, quotes removed.
 * @param {string} event
 * @returns {string[]}
 */
function triggerPathEntries(event: string): string[] {
  const entries: string[] = [];
  for (const line of triggerPaths(event).split('\n')) {
    const match = line.match(/^ {6}- (.+)$/);
    if (match) entries.push(unquote(match[1]));
  }
  return entries;
}

interface IsCoveredByGateOptions {
  pathspec: string[];
}

/**
 * True when the gate pathspec tests this trigger entry. A `dir/**` entry is covered by
 * its directory, and every other entry must appear in the pathspec verbatim.
 * @param {string} entry
 * @param {IsCoveredByGateOptions} options
 * @returns {boolean}
 */
function isCoveredByGate(
  entry: string,
  options: IsCoveredByGateOptions,
): boolean {
  if (options.pathspec.includes(entry)) return true;
  return entry.endsWith('/**') && options.pathspec.includes(entry.slice(0, -3));
}

/**
 * Push paths that only the web job uses. The starter gate line leaves them out on
 * purpose: a change to them skips the Android and iOS jobs, not the web job.
 */
const WEB_ONLY_PUSH_PATHS = ['scripts/playwright-local-browsers.ts'];

test('every paths: entry of the push trigger is covered by the starter gate pathspec', () => {
  const [starter] = gateLines();
  const missing = triggerPathEntries('push').filter(
    (entry) =>
      !WEB_ONLY_PUSH_PATHS.includes(entry) &&
      !isCoveredByGate(entry, { pathspec: starter }),
  );
  assert.deepEqual(missing, [], 'paths missing from the starter gate pathspec');
});

test('the web gate line tests the web-only push paths', () => {
  const [, web] = gateLines();
  for (const entry of WEB_ONLY_PUSH_PATHS) {
    assert.ok(web.includes(entry), `${entry} is not in the web gate line`);
  }
});

/** The ios job has no changes gate: its own draft and label rules decide. */
test('the ios job does not depend on the changes gate', () => {
  const job = workflow.slice(workflow.indexOf('\n  ios:\n'));
  assert.doesNotMatch(job, /^    needs:/m);
  assert.doesNotMatch(job, /needs\.changes/);
  assert.match(job, /!github\.event\.pull_request\.draft/);
  assert.match(
    job,
    /contains\(github\.event\.pull_request\.labels\.\*\.name, 'ios'\)/,
  );
});

/** The web job waits for `changes` and runs unless the gate says web is false. */
test('the web job is gated on changes.outputs.web', () => {
  const start = workflow.indexOf('\n  web:\n');
  const job = workflow.slice(start, workflow.indexOf('\n  android:\n', start));
  assert.match(job, /^    needs: changes$/m);
  assert.match(job, /needs\.changes\.outputs\.web != 'false'/);
});

/** One version pin: the file it lives in and the pattern that captures the version. */
interface PinOptions {
  file: string;
  pattern: RegExp;
}

/**
 * The version a starter file pins, read from examples/vote.
 * @param {PinOptions} options
 * @returns {string}
 */
function starterPin(options: PinOptions): string {
  const text = fs.readFileSync(
    path.join(import.meta.dirname, '../../examples/vote', options.file),
    'utf8',
  );
  const match = text.match(options.pattern);
  assert.ok(match, `${options.file}: no version pin found`);
  return match[1];
}

/**
 * The four version pins RELEASING.md section 5 says to keep equal.
 * @returns {Record<string, string>}
 */
function starterPins(): Record<string, string> {
  return {
    'package.json': starterPin({
      file: 'package.json',
      pattern: /"@ekrooh\/bare": "([^"]+)"/,
    }),
    'android/app/build.gradle': starterPin({
      file: 'android/app/build.gradle',
      pattern: /bare-host:([\d.]+)"/,
    }),
    'ios/project.yml': starterPin({
      file: 'ios/project.yml',
      pattern: /exactVersion: ([\d.]+)/,
    }),
    'ios/Vote.xcodeproj/project.pbxproj': starterPin({
      file: 'ios/Vote.xcodeproj/project.pbxproj',
      pattern: /version = ([\d.]+);/,
    }),
  };
}

test('the four starter version pins in RELEASING.md section 5 are equal', () => {
  const pins = starterPins();
  assert.equal(new Set(Object.values(pins)).size, 1, JSON.stringify(pins));
});
