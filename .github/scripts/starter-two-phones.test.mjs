// Run: node --test .github/scripts/starter-two-phones.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const source = fs.readFileSync(
  new URL('./starter-two-phones.mjs', import.meta.url),
  'utf8',
);
const pick = (re) => source.match(re)[0];
const {
  logCommandTimes,
  developerPath,
  addHarness,
  developerLine,
  pickIphone,
  installedIphone,
  launchDump,
} = new Function(
  'fs',
  'path',
  `${pick(/function logCommandTimes[\s\S]*?\n}\n/)}
${pick(/function addHarness[\s\S]*?\n}\n/)}
${pick(/function developerPath[\s\S]*?\n}\n/)}
${pick(/function developerLine[\s\S]*?\n}\n/)}
${pick(/function launchDump[\s\S]*?\n}\n/)}
${pick(/function installedIphone[\s\S]*?\n}\n/)}
${pick(/function pickIphone[\s\S]*?\n}\n/)}
return { logCommandTimes, developerPath, addHarness, developerLine, pickIphone, installedIphone, launchDump };`,
)(fs, path);

test('a failed run keeps its screenshots and logs for the upload step', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-debug-'));
  const run = path.join(folder, 'One step of the two-phone walk');
  fs.mkdirSync(path.join(run, 'logs'), { recursive: true });
  fs.writeFileSync(
    path.join(run, 'commands.json'),
    JSON.stringify([
      {
        command: {
          extendedWaitUntilCommand: { label: 'Phone sees the others' },
        },
        metadata: { status: 'FAILED', duration: 150000 },
      },
    ]),
  );
  fs.writeFileSync(path.join(run, 'logs', 'maestro.log'), 'log');
  const logged = [];
  const log = console.log;
  console.log = (line) => logged.push(line);
  logCommandTimes(folder, 'emulator-5556', 'joinwait');
  console.log = log;
  assert.ok(fs.existsSync(path.join(run, 'logs', 'maestro.log')));
  assert.ok(fs.existsSync(path.join(run, 'commands.json')));
  assert.match(logged.join('\n'), /Phone sees the others: 150000 ms/);
});

test('the join runs once: no standing retry around it', () => {
  assert.doesNotMatch(source, /joinWithRetry|joinFailed/);
});

test('pickIphone takes the newest available iOS runtime and an iPhone type', () => {
  const list = {
    runtimes: [
      {
        identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-17-5',
        version: '17.5',
        isAvailable: true,
      },
      {
        identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-2',
        version: '18.2',
        isAvailable: true,
      },
      {
        identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-0',
        version: '26.0',
        isAvailable: false,
      },
      {
        identifier: 'com.apple.CoreSimulator.SimRuntime.watchOS-11-0',
        version: '11.0',
        isAvailable: true,
      },
    ],
    devicetypes: [
      {
        identifier: 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro',
        name: 'iPad Pro',
      },
      {
        identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
        name: 'iPhone 16',
      },
    ],
  };
  assert.deepEqual(pickIphone(list), {
    deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16',
    runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-2',
  });
});

test('pickIphone skips a newer runtime that is not iOS', () => {
  const list = {
    runtimes: [
      {
        identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-9-3',
        version: '9.3',
        isAvailable: true,
      },
      {
        identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-0',
        version: '26.0',
        isAvailable: true,
      },
      {
        identifier: 'com.apple.CoreSimulator.SimRuntime.xrOS-26-1',
        version: '26.1',
        isAvailable: true,
      },
    ],
    devicetypes: [
      {
        identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17',
        name: 'iPhone 17',
      },
    ],
  };
  assert.equal(
    pickIphone(list).runtime,
    'com.apple.CoreSimulator.SimRuntime.iOS-26-0',
  );
});

test('installedIphone takes one available iPhone and skips iPads and unavailable ones', () => {
  const rt = 'com.apple.CoreSimulator.SimRuntime.iOS-26-0';
  const device = (udid, name, isAvailable = true) => ({
    udid,
    name,
    isAvailable,
  });
  const list = {
    devices: {
      [rt]: [
        device('a', 'iPad Pro'),
        device('b', 'iPhone 17', false),
        device('c', 'iPhone 17 Pro'),
        device('d', 'iPhone 17 Pro Max'),
        device('e', 'iPhone Air'),
      ],
    },
  };
  assert.equal(installedIphone(list, rt).udid, 'c');
  assert.equal(installedIphone(list, 'missing'), undefined);
  list.devices[rt].push(device('f', 'iPhone 16e'), device('g', 'iPhone 17'));
  assert.equal(
    installedIphone(list, rt).udid,
    'f',
    'a base model comes before Pro, Max and Air',
  );
});

test('the developer path is the total minus the Maestro start-up', () => {
  assert.equal(developerPath({ totalSeconds: 1000, harness: 400_400 }), 600);
  assert.equal(developerPath({ totalSeconds: 300, harness: 0 }), 300);
});

test('logCommandTimes returns the summed command durations', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'maestro-sum-'));
  for (const [name, ms] of [
    ['a', 1500],
    ['b', 2500],
  ]) {
    fs.mkdirSync(path.join(folder, name));
    fs.writeFileSync(
      path.join(folder, name, 'commands.json'),
      JSON.stringify([
        {
          command: { tapOnElement: { label: name } },
          metadata: { duration: ms },
        },
      ]),
    );
  }
  const log = console.log;
  console.log = () => {};
  try {
    assert.equal(logCommandTimes(folder, 's', 'act'), 4000);
  } finally {
    console.log = log;
  }
});

test('harness time adds each run up and never counts a negative share', () => {
  assert.equal(addHarness(0, 5000, 3000), 2000);
  assert.equal(addHarness(2000, 6000, 1000), 7000);
  assert.equal(addHarness(2000, 1000, 4000), 2000);
});

test('the developer path line is printed on iOS only', () => {
  assert.equal(developerLine(true, 500, 100_000), 'developer path 400 s');
  assert.equal(developerLine(false, 500, 100_000), undefined);
});

test('a hung launch logs its output and only the two Simulators', () => {
  const list = [
    '== Devices ==',
    '    phone0 (AAA-1) (Booted)',
    '    phone1 (BBB-2) (Booted)',
    '    iPhone 17 (CCC-3) (Shutdown)',
  ].join('\n');
  assert.deepEqual(
    launchDump(
      'BBB-2',
      ['waiting'],
      { stdout: list },
      ['AAA-1', 'BBB-2'],
      ['Load Avg: 9.1'],
    ),
    [
      '--- launch on BBB-2 ---',
      'waiting',
      '--- load ---',
      'Load Avg: 9.1',
      '--- simctl list devices (these two) ---',
      '    phone0 (AAA-1) (Booted)',
      '    phone1 (BBB-2) (Booted)',
    ],
  );
});

test('a timed-out device list shows the error instead of an empty section', () => {
  assert.deepEqual(
    launchDump(
      'BBB-2',
      ['waiting'],
      { error: new Error('spawnSync ETIMEDOUT') },
      ['AAA-1', 'BBB-2'],
    ),
    [
      '--- launch on BBB-2 ---',
      'waiting',
      '--- load ---',
      '--- simctl list devices (these two) ---',
      'Error: spawnSync ETIMEDOUT',
    ],
  );
});

test('an adb call to a device that never comes is stopped, so the failure report prints', () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-hang-'));
  // `adb logcat` with no device prints "- waiting for device -" and waits.
  fs.writeFileSync(
    path.join(bin, 'adb'),
    '#!/bin/sh\necho "- waiting for device -" >&2\nexec sleep 30\n',
    { mode: 0o755 },
  );
  const adbSource = pick(/const adb = [\s\S]*?\n  }\);\n/).replace(
    'ADB_LIMIT_MS',
    '300',
  );
  // spawnSync blocks the event loop, so the call runs in its own process.
  const report = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { spawnSync } from 'node:child_process';\n${adbSource}console.log(JSON.stringify(adb('emulator-5554', 'logcat', '-d').stdout));`,
    ],
    {
      encoding: 'utf8',
      timeout: 5000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    },
  );
  assert.equal(report.error, undefined);
  assert.equal(report.stdout.trim(), '""');
});

test('topology H boots one emulator: the browser page is the second device', () => {
  assert.match(
    source,
    /const androidSerials = topology === 'H' \? SERIALS\.slice\(0, 1\) : SERIALS;/,
  );
});

test('H pairs the device with the browser page, not a second emulator', () => {
  assert.match(
    source,
    /const \[phoneA, phoneB\] = ios \? udids : androidSerials;/,
  );
  assert.match(source, /if \(topology === 'H'\) \{/);
});

test('the Android emulator loops use the booted serials only', () => {
  assert.match(
    source,
    /for \(const serial of ios \? \[\] : androidSerials\) \{/,
  );
  assert.match(
    source,
    /if \(!ios\) for \(const serial of androidSerials\) adb\(serial, 'emu', 'kill'\);/,
  );
});

test('H and iOS: the browser page is the second peer, and only the device joins', () => {
  assert.match(source, /const browserPeer = ios \|\| topology === 'H';/);
  assert.match(
    source,
    /const joiners = browserPeer \? \[phoneA\] : \[phoneB\];/,
  );
  assert.match(source, /const expect = '1 other device connected';/);
});

test('the vote check waits on the browser page for H and iOS, and on phone B otherwise', () => {
  assert.match(source, /const voter = ios \? 'the iPhone' : 'A';/);
  assert.match(
    source,
    /const second = browserPeer \? 'the browser page' : 'phone B';/,
  );
  assert.match(
    source,
    /const seen = browserPeer \? undefined : maestro\(phoneB, 'see'\);/,
  );
  assert.match(source, /const seenOk = browserPeer\n {4}\? await browserPage/);
  assert.match(
    source,
    /\.waitFor\(\{ timeout: \(ios \? VOTE_IOS : VOTE\) \* 1000 \}\)/,
  );
  assert.match(source, /if \(seenOk\) \{/);
  assert.match(source, /if \(!voted\.ok \|\| !seenOk\) \{/);
});

test('H keeps the browser page open on every platform: it is the peer step 9 watches', () => {
  assert.match(
    source,
    /invite = await read\(\);\n {4}\/\/ The page is the second device[^\n]*\n {4}browserPage = page;/,
  );
  assert.doesNotMatch(source, /context\.close\(\)/);
});

test('the step 9 label names the browser page for H and iOS', () => {
  assert.match(
    source,
    /browserPeer\n {6}\? `vote Tea on \$\{voter\}, the browser page shows Tea \(1\) \(vote\)`/,
  );
});

test('native sync: no Tea (0) wait, but the vote still taps on Tea (0) before the Tea (1) wait', () => {
  const flow = fs.readFileSync(
    new URL('./starter-vote-native-sync.yaml', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(flow, /label: App shows Tea \(0\)/);
  const tap = flow.indexOf('label: Vote Tea');
  const count = flow.indexOf('label: Count goes up to Tea (1)');
  assert.ok(tap > 0 && count > tap, 'vote tap comes before the Tea (1) wait');
  assert.match(flow.slice(tap, count), /text: Tea \(0\)/);
});
