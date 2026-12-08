/**
 * Run: node --test .github/scripts/starter-android-artifacts.test.mjs. Checks the failure files the Android reload job writes, with the device reads faked.
 */
import assert from 'node:assert/strict';
import { saveArtifacts } from './starter-android-artifacts.mjs';
import { test } from 'node:test';

const REPORT = 'starter android reload: FAIL at reopen';
const DIR = 'reload-artifacts';

/**
 * Runs saveArtifacts with fake device reads and returns the files it wrote, by name.
 * @param {{ readLogcat?: () => string, readScreen?: () => Uint8Array }} reads
 * @returns {Record<string, string | Uint8Array>}
 */
function save(reads) {
  const files = {};
  saveArtifacts({
    dir: DIR,
    report: REPORT,
    readLogcat: reads.readLogcat ?? (() => 'logcat line\n'),
    readScreen: reads.readScreen ?? (() => Buffer.from('png')),
    mkdir: () => {},
    write: (name, content) => {
      files[name] = content;
    },
  });
  return files;
}

test('writes the report, the logcat and the screenshot', () => {
  const files = save({});
  assert.deepEqual(Object.keys(files).sort(), [
    'attach-log.txt',
    'logcat.txt',
    'screen.png',
  ]);
  assert.equal(files['attach-log.txt'], REPORT);
  assert.equal(files['logcat.txt'], 'logcat line\n');
  assert.deepEqual(files['screen.png'], Buffer.from('png'));
});

test('a failing logcat read writes its first line and keeps the other files', () => {
  const files = save({
    readLogcat: () => {
      throw new Error('device offline\nsecond line');
    },
  });
  assert.equal(files['logcat.txt'], 'adb logcat failed: device offline\n');
  assert.deepEqual(files['screen.png'], Buffer.from('png'));
  assert.equal(files['attach-log.txt'], REPORT);
});

test('a failing screenshot is skipped and the other files still upload', () => {
  const files = save({
    readScreen: () => {
      throw new Error('screencap timed out');
    },
  });
  assert.equal(Object.hasOwn(files, 'screen.png'), false);
  assert.equal(files['logcat.txt'], 'logcat line\n');
  assert.equal(files['attach-log.txt'], REPORT);
});

test('without a dir nothing is read, created or written', () => {
  const calls = [];
  saveArtifacts({
    dir: undefined,
    report: REPORT,
    readLogcat: () => calls.push('logcat') && '',
    readScreen: () => calls.push('screen') && new Uint8Array(),
    mkdir: () => calls.push('mkdir'),
    write: () => calls.push('write'),
  });
  assert.deepEqual(calls, []);
});

test('the directory is created before the first file is written', () => {
  const calls = [];
  saveArtifacts({
    dir: DIR,
    report: REPORT,
    readLogcat: () => 'logcat line\n',
    readScreen: () => Buffer.from('png'),
    mkdir: (dir) => calls.push(`mkdir ${dir}`),
    write: (name) => calls.push(`write ${name}`),
  });
  assert.deepEqual(calls, [
    `mkdir ${DIR}`,
    'write attach-log.txt',
    'write logcat.txt',
    'write screen.png',
  ]);
});
