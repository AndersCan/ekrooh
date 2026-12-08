/**
 * Run: node --test .github/scripts/starter-changes-gate.test.mjs. Runs the starter workflow's `changes` gate on fixture commits, and checks both triggers list e2e/package.json.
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
function triggerSection(event) {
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

/**
 * @param {string} dir
 * @param {WriteOptions} options
 */
function write(dir, options) {
  fs.mkdirSync(path.dirname(path.join(dir, options.file)), { recursive: true });
  fs.writeFileSync(path.join(dir, options.file), options.text);
}

/**
 * @typedef {object} RunGateOptions
 * @property {string[]} [changed] Files the head commit rewrites. Omitted: one commit only.
 */

/**
 * @typedef {object} WriteOptions
 * @property {string} file
 * @property {string} text
 */

/**
 * Base commit with every file, then a head commit rewriting `changed`. Runs the gate
 * as GitHub does (`bash -e`) and returns the `starter` output.
 * @param {string} event
 * @param {RunGateOptions} options
 * @returns {string}
 */
function runGate(event, options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-gate-'));
  const dir = path.join(root, 'repo');
  fs.mkdirSync(dir);
  function git(...args) {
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
  const match = fs
    .readFileSync(output, 'utf8')
    .match(/^starter=(true|false)$/m);
  assert.ok(match, 'the gate wrote no starter output');
  return match[1];
}

test('a pull request that changes e2e/package.json runs the starter jobs', () => {
  assert.equal(
    runGate('pull_request', { changed: ['e2e/package.json'] }),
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

test('a git error (no parent commit) falls through to true', () => {
  assert.equal(runGate('pull_request', {}), 'true');
});

test('push and pull_request triggers both list e2e/package.json', () => {
  for (const event of ['push', 'pull_request']) {
    assert.match(triggerSection(event), /^ {6}- e2e\/package\.json$/m, event);
  }
});

test('the Android reload job uploads its failure files', () => {
  const step = workflow.slice(
    workflow.indexOf('- name: Edit render.ts, wait for the emulator to reload'),
  );
  const script = step.match(/^ {10}script: (.*)$/m);
  assert.ok(script, 'the reload step has no script line');
  assert.match(
    script[1],
    /starter-android-reload\.mjs "\$STARTER_DIR" "\$RUNNER_TEMP\/reload-artifacts"$/,
  );
  const upload = step.indexOf('- name: Upload the reload failure files');
  assert.notEqual(upload, -1, 'the reload job has no failure upload step');
  assert.match(step.slice(upload), /if: \$\{\{ failure\(\) \}\}/);
  assert.match(
    step.slice(upload),
    /path: \$\{\{ runner\.temp \}\}\/reload-artifacts$/m,
  );
});
