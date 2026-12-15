// Run: node --test .github/scripts/starter-two-phones.e2e.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(
  fs.readFileSync(new URL('./starter-two-phones.ts', import.meta.url), 'utf8'),
);
function pick(pattern: RegExp): string {
  const found = source.match(pattern);
  assert.ok(found);
  return found[0];
}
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
  const logged: string[] = [];
  const log = console.log;
  console.log = (line) => logged.push(line);
  logCommandTimes(folder, { serial: 'emulator-5556', act: 'joinwait' });
  console.log = log;
  assert.ok(fs.existsSync(path.join(run, 'logs', 'maestro.log')));
  assert.ok(fs.existsSync(path.join(run, 'commands.json')));
  assert.match(
    logged.join('\n'),
    /joinwait emulator-5556 Phone sees the others: 150000 ms/,
  );
});

test('the join runs once: no standing retry around it', () => {
  assert.doesNotMatch(source, /joinWithRetry|joinFailed/);
  const start = source.indexOf(
    'for (const [index, serial] of joiners.entries())',
  );
  const end = source.indexOf('lap(`${serial} ${act', start);
  assert.ok(start > 0 && end > start, 'join loop found');
  const loop = source.slice(start, end);
  assert.equal(loop.match(/\bawait\b/g)?.length, 1);
  // The one await must be the single Maestro run itself, not a helper that retries.
  const awaitedRun =
    /await \(ios\s*\?\s*maestroIos\(serial, \{ act, env \}\)\s*:\s*maestro\(serial, \{ act, env \}\)\)/;
  assert.match(loop, awaitedRun);
  // Apart from the awaited ternary (one call per platform), no Maestro call may run.
  assert.doesNotMatch(loop.replace(awaitedRun, ''), /\bmaestro(?:Ios)?\(/);
  /**
   * The iOS helper may run Maestro only inside its attempt loop, and only
   * again when the driver was not ready in time.
   */
  const helperStart = source.indexOf('async function maestroIos(');
  const helperEnd = source.indexOf('\n}\n', helperStart);
  assert.ok(helperStart > 0 && helperEnd > helperStart, 'maestroIos found');
  const helper = source.slice(helperStart, helperEnd);
  assert.equal(helper.match(/\bmaestro\(/g)?.length, 1);
  // Exactly two loops: the attempt loop and the driver stop loop inside it.
  assert.equal(helper.match(/\b(?:for|while)\s*\(|\bdo\s*\{/g)?.length, 2);
  assert.match(helper, /for \(const id of udids\) await stopIosDriver\(id\);/);
  assert.match(
    helper,
    /for \(let attempt = 1; attempt <= DRIVER_ATTEMPTS; attempt\+\+\) \{\n[\s\S]*?\bawait maestro\(udid, \{ act, env \}\);/,
  );
  assert.match(
    helper,
    /\|\|\s*!result\.lines\.some\(\(l\) => l\.includes\('driver not ready in time'\)\)\s*\)\s*break;/,
  );
  assert.match(source, /const DRIVER_ATTEMPTS = 2;/);
});

test('the two-phone flow has no retry: the join types the invite once', () => {
  const flow = fs.readFileSync(
    new URL('./starter-two-phones.yaml', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(flow, /^\s*-?\s*retry:/m);
});

test('the invite box is cleared and retyped only when it lacks the code, and the check stays outside any retry', () => {
  const flow = fs.readFileSync(
    new URL('./starter-two-phones.yaml', import.meta.url),
    'utf8',
  );
  assert.match(
    flow,
    /notVisible: \$\{INVITE\}\n\s*commands:\n\s*- tapOn:\n\s*label: Focus the invite box\n\s*text: Invite code from another device\n\s*- eraseText:\n\s*label: Clear what the box holds\n\s*- inputText:\n\s*label: Type the invite code again\n\s*text: \$\{INVITE\}/,
  );
  assert.match(
    flow,
    /\n {6}- assertVisible:\n\s*label: The invite box shows the code\n\s*text: \$\{INVITE\}\n/,
  );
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
  interface DeviceOptions {
    udid: string;
    name: string;
    isAvailable?: boolean;
  }
  function device(options: DeviceOptions) {
    return {
      udid: options.udid,
      name: options.name,
      isAvailable: options.isAvailable ?? true,
    };
  }
  const list = {
    devices: {
      [rt]: [
        device({ udid: 'a', name: 'iPad Pro' }),
        device({ udid: 'b', name: 'iPhone 17', isAvailable: false }),
        device({ udid: 'c', name: 'iPhone 17 Pro' }),
        device({ udid: 'd', name: 'iPhone 17 Pro Max' }),
        device({ udid: 'e', name: 'iPhone Air' }),
      ],
    },
  };
  assert.equal(installedIphone(list, { runtime: rt }).udid, 'c');
  assert.equal(installedIphone(list, { runtime: 'missing' }), undefined);
  list.devices[rt].push(
    device({ udid: 'f', name: 'iPhone 16e' }),
    device({ udid: 'g', name: 'iPhone 17' }),
  );
  assert.equal(
    installedIphone(list, { runtime: rt }).udid,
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
  const sized: [string, number][] = [
    ['a', 1500],
    ['b', 2500],
  ];
  for (const [name, ms] of sized) {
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
  const logged: string[] = [];
  const log = console.log;
  console.log = (line) => logged.push(line);
  try {
    assert.equal(logCommandTimes(folder, { serial: 's', act: 'act' }), 4000);
  } finally {
    console.log = log;
  }
  assert.deepEqual(logged, ['    act s a: 1500 ms', '    act s b: 2500 ms']);
});

test('harness time adds each run up and never counts a negative share', () => {
  assert.equal(addHarness({ total: 0, runMs: 5000, commandsMs: 3000 }), 2000);
  assert.equal(
    addHarness({ total: 2000, runMs: 6000, commandsMs: 1000 }),
    7000,
  );
  assert.equal(
    addHarness({ total: 2000, runMs: 1000, commandsMs: 4000 }),
    2000,
  );
});

test('the developer path line is printed on iOS only', () => {
  assert.equal(
    developerLine({ isIos: true, totalSeconds: 500, harness: 100_000 }),
    'developer path 400 s',
  );
  assert.equal(
    developerLine({ isIos: false, totalSeconds: 500, harness: 100_000 }),
    undefined,
  );
});

test('a hung launch logs its output and only the two Simulators', () => {
  const list = [
    '== Devices ==',
    '    phone0 (AAA-1) (Booted)',
    '    phone1 (BBB-2) (Booted)',
    '    iPhone 17 (CCC-3) (Shutdown)',
  ].join('\n');
  assert.deepEqual(
    launchDump('BBB-2', {
      launchLines: ['waiting'],
      listed: { stdout: list },
      udids: ['AAA-1', 'BBB-2'],
      load: ['Load Avg: 9.1'],
    }),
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
    launchDump('BBB-2', {
      launchLines: ['waiting'],
      listed: { error: new Error('spawnSync ETIMEDOUT') },
      udids: ['AAA-1', 'BBB-2'],
    }),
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
  const adbSource = pick(/function adb[\s\S]*?\n}\n/).replace(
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
