import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

const source = stripTypeScriptTypes(
  fs.readFileSync(new URL('./starter-two-phones.ts', import.meta.url), 'utf8'),
);
function pickBody(pattern: RegExp): string {
  const found = source.match(pattern);
  assert.ok(found);
  return found[0];
}
const body = pickBody(/function startBoot[\s\S]*?\n}\n/);
interface LoadOptions {
  simctl: (...args: string[]) => unknown;
  run: () => { child: EventEmitter };
}
function load(options: LoadOptions): (name: string) => void {
  return new Function('simctl', 'run', `${body}\nreturn startBoot;`)(
    options.simctl,
    options.run,
  );
}

test('each Simulator is booted, then logs its own boot time when its bootstatus exits', () => {
  const calls: string[] = [];
  const children: EventEmitter[] = [];
  function simctl(...args: string[]) {
    return calls.push(args.join(' '));
  }
  const run = () => {
    const child = new EventEmitter();
    children.push(child);
    return { child };
  };
  const lines: string[] = [];
  const log = console.log;
  console.log = (line) => lines.push(line);
  try {
    const start = load({ simctl, run });
    start('A');
    start('B');
    children[1].emit('exit', 0);
    children[0].emit('exit', 0);
  } finally {
    console.log = log;
  }
  assert.deepEqual(calls, ['boot A', 'boot B']);
  assert.deepEqual(
    lines.map((l) => l.replace(/\d+ s$/, 'N s')),
    ['  boot B: N s', '  boot A: N s'],
  );
});

test('the harness total grows with every maestro() run', async () => {
  const maestroSource = pickBody(/async function maestro\([\s\S]*?\n}\n/);
  const addSource = pickBody(/function addHarness[\s\S]*?\n}\n/);
  const clock = [0, 100, 200, 400];
  const make = new Function(
    'path',
    'run',
    'finish',
    'logCommandTimes',
    'Date',
    `let harnessMs = 0; let maestroRuns = 0; const maestroLines = [];
const debugOutput = 'd'; const root = 'r'; const ios = true; const VOTE = 1; const VOTE_IOS = 2;
${addSource}
${maestroSource}
return { maestro, total: () => harnessMs };`,
  );
  const times = [...clock];
  const fakeDate = { now: () => times.shift() };
  const timed: unknown[] = [];
  const { maestro, total } = make(
    { join: (...parts: string[]) => parts.join('/') },
    () => ({ lines: [] }),
    async () => true,
    (_folder: string, options: unknown) => {
      timed.push(options);
      return 50;
    },
    fakeDate,
  );
  await maestro('A', { act: 'see' });
  assert.equal(total(), 50);
  await maestro('A', { act: 'vote' });
  assert.deepEqual(timed, [
    { serial: 'A', act: 'see' },
    { serial: 'A', act: 'vote' },
  ]);
  assert.equal(total(), 50 + 150);
});

test('the developer-path line is asked for with the walk platform, so Android prints none', () => {
  assert.match(
    source,
    /developerLine\(\{\n    isIos: ios,\n    totalSeconds: total,\n    harness: harnessMs,\n  \}\)/,
  );
});
