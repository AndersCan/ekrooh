#!/usr/bin/env node
/**
 * Two phones vote in sync: follows Start here's commands in order on a fresh
 * starter copy, with two Android emulators on this machine, and times every step.
 * `node .github/scripts/starter-two-phones.ts <fresh starter copy> [--platform android|ios] [--topology H|P]`
 *   H (default): both phones join the browser page's room (Start here's paste step).
 *   P: phone B joins phone A's room, no browser (Android only).
 * --platform ios runs one iPhone Simulator on a Mac plus the vote page in Chromium as the
 * second device: steps 4-6 stand in for Xcode's Run build, the device menu and Run;
 * needs `xcrun`, `xcodebuild`, `maestro`.
 * Steps 4-6 stand in for Android Studio (Gradle sync, Device Manager, Run); the
 * paste is typed through Maestro. Needs `maestro`, `adb`, `avdmanager` on PATH,
 * ANDROID_HOME, system image `system-images;android-35;default;x86_64`,
 * and `npm ci` + `npm run playwright:install` at the repo root.
 * Prints `step <n> <name>: <s> s (doc|stand-in)` and `total <s> s of 300`, and
 * writes the same table to $GITHUB_STEP_SUMMARY. A total over 300 s only warns.
 * Set WALK_GET_SECONDS to the seconds the degit or cp step took.
 */
import { spawn, spawnSync } from 'node:child_process';
import type {
  ChildProcess,
  ChildProcessByStdio,
  SpawnOptions,
  SpawnSyncReturns,
} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserType, Page } from '@playwright/test';
import type { Readable } from 'node:stream';

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

// Budgets in seconds. Every wait is on what a process or page shows, never a sleep.
const INSTALL = 240;
const SYNC = 120;
const READY = 120;
const BUILD = 600;
const BOOT = 360;
const BOOT_IOS = 900;
const INSTALL_IOS = 600;
const APK = 60;
const CODE = 150;
const JOIN = 240;
const VOTE = 300;
// Maestro's iOS driver takes minutes to start on a hosted Mac (452 s for one run in Starter / ios).
const VOTE_IOS = 480;
const DRIVER_EXIT = 10;
const DRIVER_ATTEMPTS = 2;
const DRIVER_ID = 'dev.mobile.maestro-driver-iosUITests.xctrunner';
const GOAL = 300;
const KILL_GRACE_MS = 5000;
const LOG_LINES = 40;
const SERIALS = ['emulator-5554', 'emulator-5556'];
// AOSP image. Hypothesis, not proven: with google_apis, Play services churn at boot and adb drops the phone as `device offline` under Maestro's launch; the default image has no Play services.
const IMAGE = 'system-images;android-35;default;x86_64';
const APP = 'com.example.vote';

interface SimulatorRuntime {
  identifier: string;
  version: string;
  isAvailable: boolean;
}

interface SimulatorDevice {
  name: string;
  udid: string;
  isAvailable: boolean;
}

interface SimulatorList {
  runtimes: SimulatorRuntime[];
  devicetypes: { identifier: string; name: string }[];
  devices: Record<string, SimulatorDevice[]>;
}

// One step of the walk, as printed and as written to the summary table.
interface Step {
  n: number;
  name: string;
  kind: string;
  wanted: string;
}

interface Row {
  n: number;
  name: string;
  s: number;
  kind: string;
}

// A started child process: its output lines and its exit code, signal or error.
interface RunState {
  child: ChildProcessByStdio<ChildProcess['stdin'], Readable, Readable>;
  lines: string[];
  exit: string | ChildProcess['exitCode'];
  ready?: boolean;
}

interface CdpTarget {
  webSocketDebuggerUrl?: string;
}

interface MaestroResult {
  ok: boolean;
  lines: string[];
}

// The newest available iOS runtime and the first iPhone device type, from `xcrun simctl list --json`.
function pickIphone(list: SimulatorList) {
  const runtime = list.runtimes
    .filter((r) => r.isAvailable && r.identifier.includes('.iOS-'))
    .sort((a, b) =>
      b.version.localeCompare(a.version, undefined, { numeric: true }),
    )[0];
  const deviceType = list.devicetypes.find((d) => d.name.startsWith('iPhone'));
  if (!deviceType) throw new Error('no iPhone device type in simctl list');
  return { deviceType: deviceType.identifier, runtime: runtime.identifier };
}

// One available iPhone Simulator the image already ships on a runtime, a base model before Pro (which includes Pro Max) and Air:
// two Simulators ran the 3-core, 7 GB Mac out of memory.
interface InstalledIphoneOptions {
  runtime: string;
}

function installedIphone(list: SimulatorList, options: InstalledIphoneOptions) {
  function large(device: SimulatorDevice) {
    return /Pro|Air/.test(device.name);
  }
  const phones = (list.devices[options.runtime] ?? []).filter(
    (d) => d.isAvailable && d.name.startsWith('iPhone'),
  );
  return [...phones.filter((d) => !large(d)), ...phones.filter(large)][0];
}

function usage(message: string): never {
  console.error(message);
  process.exit(2);
}

const args = process.argv.slice(2);
const topologyAt = args.indexOf('--topology');
const topology = topologyAt === -1 ? 'H' : args.splice(topologyAt, 2)[1];
const platformAt = args.indexOf('--platform');
const platform = platformAt === -1 ? 'android' : args.splice(platformAt, 2)[1];
const ios = platform === 'ios';
const dir = args[0] ? path.resolve(args[0]) : null;
if (
  !dir ||
  !['H', 'P'].includes(topology) ||
  !['android', 'ios'].includes(platform)
) {
  usage(
    'usage: node .github/scripts/starter-two-phones.ts <starter-dir> [--platform android|ios] [--topology H|P]',
  );
}
if (ios && topology === 'P') {
  usage(
    "topology P reads phone A's code over the Android WebView debug socket; iOS supports H only",
  );
}
if (!fs.existsSync(path.join(dir, 'package.json'))) {
  usage(`${dir} has no package.json: pass a fresh copy of the starter`);
}
if (fs.existsSync(path.join(dir, '.dev-storage'))) {
  usage(
    `${dir}/.dev-storage exists: the walk needs fresh devices; use a fresh copy of the starter`,
  );
}
function onPath(name: string) {
  return (process.env.PATH ?? '')
    .split(path.delimiter)
    .some((entry) => entry && fs.existsSync(path.join(entry, name)));
}
if (!onPath('maestro')) usage('maestro not found: install Maestro 2.12.1');
let emulatorBin = '';
if (!ios) {
  for (const [name, hint] of [
    ['adb', 'install the Android platform-tools'],
    ['avdmanager', 'install the Android command-line tools'],
  ]) {
    if (!onPath(name)) usage(`${name} not found: ${hint}`);
  }
  const sdk = process.env.ANDROID_HOME;
  if (!sdk) usage('ANDROID_HOME is not set');
  emulatorBin = path.join(sdk, 'emulator', 'emulator');
  if (!fs.existsSync(emulatorBin))
    usage(`emulator not found at ${emulatorBin}`);
  if (!fs.existsSync(path.join(sdk, ...IMAGE.split(';')))) {
    usage(`system image ${IMAGE} is not installed: sdkmanager "${IMAGE}"`);
  }
}
process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.join(
  root,
  '.playwright-browsers',
);
let chromium: BrowserType | undefined;
try {
  ({ chromium } = await import('@playwright/test'));
} catch {
  usage('Playwright not found: run npm ci at the repo root');
}
let browser: Browser;
try {
  browser = await chromium.launch();
} catch {
  usage('Chromium not installed: run npm run playwright:install');
}

const rows: Row[] = [];
const getSeconds = Number(process.env.WALK_GET_SECONDS);
if (Number.isFinite(getSeconds) && getSeconds > 0) {
  rows.push({
    n: 0,
    name: 'get the starter (degit)',
    s: getSeconds,
    kind: 'doc',
  });
  console.log(`step 0 get the starter (degit): ${getSeconds} s (doc)`);
}
const startedAt = Date.now();
let stepStart = Date.now();
let current: Step = { n: 0, name: 'start', kind: '', wanted: '' };

interface BeginOptions {
  name: string;
  kind: string;
  wanted: string;
}

function begin(step: number, options: BeginOptions) {
  current = { n: step, ...options };
  stepStart = Date.now();
}

function done() {
  const s = Math.round((Date.now() - stepStart) / 1000);
  rows.push({ n: current.n, name: current.name, s, kind: current.kind });
  console.log(`step ${current.n} ${current.name}: ${s} s (${current.kind})`);
}

interface TailOptions {
  count: number;
}

function tail(lines: string[], options: TailOptions) {
  const kept = lines.slice(-options.count);
  return kept.join('\n');
}

interface LineBufferOptions {
  lines: string[];
}

function lineBuffer(stream: Readable, options: LineBufferOptions) {
  readline
    .createInterface({ input: stream })
    .on('line', (l) => options.lines.push(l));
}

interface RunOptions extends Omit<SpawnOptions, 'stdio'> {
  args: string[];
}

function run(command: string, options: RunOptions): RunState {
  const { args: commandArgs, ...spawnOptions } = options;
  const lines: string[] = [];
  const child = spawn(command, commandArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    ...spawnOptions,
  });
  const state: RunState = { child, lines, exit: null };
  lineBuffer(child.stdout, { lines });
  lineBuffer(child.stderr, { lines });
  child.on('exit', (code, signal) => {
    state.exit = code ?? signal;
  });
  child.on('error', (error) => {
    lines.push(String(error));
    state.exit = 'error';
  });
  return state;
}

// Playwright's connectOverCDP refuses Android WebView (no Browser context
// management), so talk to the page's debug socket directly.
interface EvaluateOverCdpOptions {
  expression: string;
}

function evaluateOverCdp(url: string, options: EvaluateOverCdpOptions) {
  const { expression } = options;
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('cdp: evaluate timed out'));
    }, 3000);
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true },
        }),
      );
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== 1) return;
      clearTimeout(timer);
      socket.close();
      resolve(message.result?.result?.value ?? '');
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error('cdp: socket error'));
    };
  });
}

interface UntilOptions {
  budget: number;
}

async function until(
  check: () => boolean | Promise<boolean>,
  options: UntilOptions,
) {
  const { budget } = options;
  const deadline = Date.now() + budget * 1000;
  while (Date.now() < deadline) {
    if (await check()) return true;
    // Gap between two checks of what a process shows; not a wait for a result.
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  // Kill timer: gives the child a moment to stop, then forces it.
  const timer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
  await exited;
  clearTimeout(timer);
}

// Runs a command to completion inside the current step's budget.
interface FinishOptions {
  budget: number;
  what: string;
}

async function finish(state: RunState, options: FinishOptions) {
  const { budget, what } = options;
  const ok = await until(() => state.exit !== null, { budget });
  if (!ok) {
    await stop(state.child);
    current.wanted = `${what} (not done in ${budget} s)`;
    return false;
  }
  if (state.exit !== 0) {
    current.wanted = `${what} (exit ${state.exit})`;
    return false;
  }
  return true;
}

// Maestro leaves the xcodebuild that hosts its iOS driver running when it gives up on
// "driver not ready in time", and that one kills the next attempt's driver mid-flow.
async function stopIosDriver(udid: string) {
  const pattern = `xcodebuild.*${udid}`;
  spawnSync('pkill', ['-f', pattern]);
  spawnSync('xcrun', ['simctl', 'terminate', udid, DRIVER_ID]);
  // pkill does not wait: the old xcodebuild must be gone before the new driver starts.
  await until(() => spawnSync('pgrep', ['-f', pattern]).status !== 0, {
    budget: DRIVER_EXIT,
  });
}

// What a hung launch leaves in the log: its own output and the state of the two Simulators.
interface LaunchDumpOptions {
  launchLines: string[];
  listed: SpawnSyncReturns<string>;
  udids: string[];
  load?: string[];
}

function launchDump(udid: string, options: LaunchDumpOptions) {
  const { launchLines, listed, udids, load } = options;
  return [
    `--- launch on ${udid} ---`,
    ...launchLines,
    '--- load ---',
    ...(load ?? []),
    '--- simctl list devices (these two) ---',
    ...(listed.error
      ? [String(listed.error)]
      : (listed.stdout ?? '')
          .split('\n')
          .filter((l) => udids.some((u) => l.includes(u)))),
  ];
}

function simctl(...rest: string[]) {
  return spawnSync('xcrun', ['simctl', ...rest], { encoding: 'utf8' });
}

// A walk that failed before the emulators booted still reports through adb;
// without a limit one call to a missing device holds the job until its timeout.
const ADB_LIMIT_MS = 30_000;
function adb(serial: string, ...rest: string[]) {
  return spawnSync('adb', ['-s', serial, ...rest], {
    encoding: 'utf8',
    timeout: ADB_LIMIT_MS,
  });
}

const emulators: RunState[] = [];
// Simulator UDIDs, filled by step 5 on iOS.
const udids: string[] = [];
let server: RunState | undefined;
const maestroLines: string[] = [];
const notes: string[] = [];
const debugOutput = path.join(
  process.env.RUNNER_TEMP || os.tmpdir(),
  'maestro-debug',
);

// Prints how long each Maestro command took, from one run's debug folder.
// Reads only; the folder stays for the upload step of a failed job.
// Returns the sum of the command durations in ms (0 without a timing file).
interface LogCommandTimesOptions {
  serial: string;
  act: string;
}

function logCommandTimes(folder: string, options: LogCommandTimesOptions) {
  const { serial, act } = options;
  let sum = 0;
  try {
    const files = fs
      .readdirSync(folder)
      .map((n) => path.join(folder, n, 'commands.json'))
      .filter((f) => fs.existsSync(f));
    for (const file of files) {
      for (const entry of JSON.parse(fs.readFileSync(file, 'utf8'))) {
        const body: { label?: string } =
          Object.values(entry.command ?? {})[0] ?? {};
        const ms = entry.metadata?.duration;
        if (body.label && ms !== undefined) {
          console.log(`    ${act} ${serial} ${body.label}: ${ms} ms`);
          sum += ms;
        }
      }
    }
  } catch {
    // No timing file: the timing is a log, not a check.
  }
  return sum;
}

let maestroRuns = 0;
// Ms the Maestro runs spent outside their commands (driver start-up): the robot's wait, not the developer's.
let harnessMs = 0;
interface MaestroOptions {
  act: string;
  env?: Record<string, string>;
}

async function maestro(
  serial: string,
  options: MaestroOptions,
): Promise<MaestroResult> {
  const { act, env = {} } = options;
  const flags = Object.entries({ ACT: act, ...env }).flatMap(([k, v]) => [
    '-e',
    `${k}=${v}`,
  ]);
  const folder = path.join(debugOutput, serial, `${++maestroRuns}-${act}`);
  const runStart = Date.now();
  const state = run('maestro', {
    args: [
      '--device',
      serial,
      'test',
      '--debug-output',
      folder,
      '--flatten-debug-output',
      ...flags,
      path.join(root, '.github/scripts/starter-two-phones.yaml'),
    ],
  });
  const ok = await finish(state, {
    budget: ios ? VOTE_IOS : VOTE,
    what: `maestro ${act} on ${serial}`,
  });
  maestroLines.push(`--- ${act} on ${serial} ---`, ...state.lines);
  const commandsMs = logCommandTimes(folder, { serial, act });
  harnessMs = addHarness({
    total: harnessMs,
    runMs: Date.now() - runStart,
    commandsMs,
  });
  return { ok, lines: state.lines };
}

// iOS: no two Maestro runs overlap, and a leftover driver of either Simulator is stopped first.
// A run whose driver never came up has not started its flow, so it gets one more try.
async function maestroIos(
  udid: string,
  options: MaestroOptions,
): Promise<MaestroResult> {
  const { act, env = {} } = options;
  let result: MaestroResult = { ok: false, lines: [] };
  for (let attempt = 1; attempt <= DRIVER_ATTEMPTS; attempt++) {
    for (const id of udids) await stopIosDriver(id);
    result = await maestro(udid, { act, env });
    if (
      result.ok ||
      !result.lines.some((l) => l.includes('driver not ready in time'))
    )
      break;
  }
  return result;
}

// Boots one Simulator and logs how long its bootstatus took.
function startBoot(udid: string): RunState {
  const bootStart = Date.now();
  simctl('boot', udid);
  const state = run('xcrun', { args: ['simctl', 'bootstatus', udid, '-b'] });
  state.child.once('exit', () =>
    console.log(
      `  boot ${udid}: ${Math.round((Date.now() - bootStart) / 1000)} s`,
    ),
  );
  return state;
}

async function walk(): Promise<boolean> {
  if (!dir) usage('usage: starter-dir is missing');
  begin(1, {
    name: 'npm install',
    kind: 'doc',
    wanted: 'npm install to finish',
  });
  if (
    !(await finish(run('npm', { args: ['ci'], cwd: dir }), {
      budget: INSTALL,
      what: 'npm install',
    }))
  )
    return false;
  done();

  // Start Here tells a developer to open the Simulator before syncing: boot now, step 5 waits for what is left.
  const booting: RunState[] = [];
  if (ios) {
    // Boot the iPhone Simulators the runner image ships instead of creating new ones.
    const listing: SimulatorList = JSON.parse(simctl('list', '--json').stdout);
    const picked = pickIphone(listing);
    const installed = installedIphone(listing, { runtime: picked.runtime });
    if (!installed) {
      current.wanted = `an installed iPhone Simulator on ${picked.runtime}`;
      return false;
    }
    simctl('shutdown', 'all');
    udids.push(installed.udid);
    booting.push(...udids.map(startBoot));
  }

  begin(2, {
    name: 'npm run sync',
    kind: 'doc',
    wanted: 'npm run sync to finish',
  });
  if (
    !(await finish(run('npm', { args: ['run', 'sync'], cwd: dir }), {
      budget: ios ? BOOT_IOS : SYNC,
      what: 'npm run sync',
    }))
  )
    return false;
  done();

  begin(3, {
    name: 'npm run dev',
    kind: 'doc',
    wanted: 'the dev server to print "vote ready:"',
  });
  // Runs the dev script directly: npm does not pass SIGTERM on to it.
  server = run('node', { args: ['scripts/dev.mjs'], cwd: dir });
  server.ready = false;
  readline.createInterface({ input: server.child.stdout }).on('line', (l) => {
    if (l.includes('vote ready:') && server) server.ready = true;
  });
  if (
    !(await until(() => server?.ready || server?.exit !== null, {
      budget: READY,
    })) ||
    server.exit !== null
  )
    return false;
  done();

  const scratch = process.env.RUNNER_TEMP || os.tmpdir();
  if (ios) {
    begin(4, {
      name: 'xcodebuild (Xcode package download + Run build)',
      kind: 'stand-in',
      wanted: 'xcodebuild to finish',
    });
    // Fresh derived-data and package folders: the BareHost package download counts, as the Gradle cache being off does on Android.
    const build = run('xcodebuild', {
      args: [
        '-project',
        'ios/Vote.xcodeproj',
        '-scheme',
        'Vote',
        '-configuration',
        'Debug',
        '-destination',
        'generic/platform=iOS Simulator',
        '-derivedDataPath',
        path.join(scratch, 'vote-build'),
        '-clonedSourcePackagesDirPath',
        path.join(scratch, 'vote-packages'),
        'CODE_SIGNING_ALLOWED=NO',
        'build',
      ],
      cwd: dir,
    });
    if (!(await finish(build, { budget: BUILD, what: 'xcodebuild' }))) {
      maestroLines.push('--- xcodebuild ---', ...build.lines);
      return false;
    }
    done();

    begin(5, {
      name: 'Simulator boot, started before sync (Xcode device menu)',
      kind: 'stand-in',
      wanted: 'the Simulator to finish booting',
    });
    for (const [index, state] of booting.entries())
      if (
        !(await finish(state, {
          budget: BOOT_IOS,
          what: `bootstatus ${udids[index]}`,
        }))
      )
        return false;
    // The first keyboard shows a slide-to-type intro sheet that covers the page and stalls Maestro's typing.
    for (const udid of udids)
      for (const key of [
        'DidShowContinuousPathIntroduction',
        'KeyboardDidShowProductivityTutorial',
      ])
        simctl(
          'spawn',
          udid,
          'defaults',
          'write',
          'com.apple.keyboard.preferences',
          key,
          '-bool',
          'true',
        );
    done();

    begin(6, {
      name: 'install and open the app on the Simulator (Run)',
      kind: 'stand-in',
      wanted: 'the app to install and open on the Simulator',
    });
    const app = path.join(
      scratch,
      'vote-build/Build/Products/Debug-iphonesimulator/Vote.app',
    );
    for (const udid of udids) {
      const installStart = Date.now();
      const install = run('xcrun', { args: ['simctl', 'install', udid, app] });
      if (
        !(await finish(install, {
          budget: INSTALL_IOS,
          what: `install on ${udid}`,
        }))
      )
        return false;
      console.log(
        `  install ${udid}: ${Math.round((Date.now() - installStart) / 1000)} s`,
      );
      const launchStart = Date.now();
      // Run also opens the app; opening it here lets the page settle while the walk goes on.
      const launch = run('xcrun', { args: ['simctl', 'launch', udid, APP] });
      if (
        !(await finish(launch, {
          budget: INSTALL_IOS,
          what: `launch on ${udid}`,
        }))
      ) {
        const listed = spawnSync('xcrun', ['simctl', 'list', 'devices'], {
          encoding: 'utf8',
          timeout: 30_000,
        });
        const load = spawnSync('top', ['-l', '1', '-n', '15', '-o', 'mem'], {
          encoding: 'utf8',
          timeout: 30_000,
        }).stdout?.split('\n');
        maestroLines.push(
          ...launchDump(udid, {
            launchLines: launch.lines,
            listed,
            udids,
            load,
          }),
        );
        return false;
      }
      console.log(
        `  launch ${udid}: ${Math.round((Date.now() - launchStart) / 1000)} s`,
      );
    }
    done();
  } else {
    begin(4, {
      name: 'gradle build (Studio sync + Run build)',
      kind: 'stand-in',
      wanted: './gradlew assembleDebug to finish',
    });
    const gradle = run('./gradlew', {
      args: ['assembleDebug'],
      cwd: path.join(dir, 'android'),
    });
    if (!(await finish(gradle, { budget: BUILD, what: 'assembleDebug' }))) {
      maestroLines.push('--- gradle ---', ...gradle.lines);
      return false;
    }
    // The Gradle daemon would hold memory the second emulator needs.
    spawnSync('./gradlew', ['--stop'], { cwd: path.join(dir, 'android') });
    done();

    begin(5, {
      name: 'create and boot two emulators (Device Manager)',
      kind: 'stand-in',
      wanted: 'both emulators to finish booting',
    });
    for (const [i, serial] of SERIALS.entries()) {
      const name = `phone${i}`;
      const created = spawnSync(
        'avdmanager',
        ['create', 'avd', '-n', name, '-k', IMAGE, '-d', 'pixel', '--force'],
        { input: 'no\n', encoding: 'utf8' },
      );
      if (created.status !== 0) {
        current.wanted = `avdmanager create ${name}: ${created.stderr || created.stdout}`;
        return false;
      }
      emulators.push(
        run(emulatorBin, {
          args: [
            '-avd',
            name,
            '-port',
            serial.split('-')[1],
            '-no-window',
            '-no-audio',
            '-no-boot-anim',
            '-gpu',
            'swiftshader_indirect',
            '-no-snapshot',
            '-cores',
            '2',
            '-memory',
            '2560',
          ],
        }),
      );
    }
    const booted = await until(
      () =>
        SERIALS.every(
          (serial) =>
            adb(
              serial,
              'shell',
              'getprop',
              'sys.boot_completed',
            ).stdout.trim() === '1',
        ),
      { budget: BOOT },
    );
    if (!booted) return false;
    for (const serial of SERIALS) {
      for (const key of [
        'window_animation_scale',
        'transition_animation_scale',
        'animator_duration_scale',
      ]) {
        adb(serial, 'shell', 'settings', 'put', 'global', key, '0');
      }
    }
    done();

    begin(6, {
      name: 'install the app on both (Run)',
      kind: 'stand-in',
      wanted: 'the app to install on both emulators',
    });
    const apk = path.join(
      dir,
      'android/app/build/outputs/apk/debug/app-debug.apk',
    );
    for (const serial of SERIALS) {
      const installed = await finish(
        run('adb', { args: ['-s', serial, 'install', '-r', apk] }),
        { budget: APK, what: `install on ${serial}` },
      );
      if (!installed) return false;
      // Run also opens the app; opening it here lets the page settle while the walk goes on.
      adb(
        serial,
        'shell',
        'monkey',
        '-p',
        APP,
        '-c',
        'android.intent.category.LAUNCHER',
        '1',
      );
    }
    done();
  }

  const [phoneA, phoneB] = ios ? udids : SERIALS;
  let invite = '';
  let browserPage: Page | undefined;
  begin(7, {
    name: 'read the invite code (copy)',
    kind: 'doc',
    wanted: 'an invite code of 32 lowercase hex characters',
  });
  if (topology === 'H') {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto('http://localhost:5173');
    const read = async () =>
      (
        (await page
          .locator('code.invite')
          .first()
          .textContent({ timeout: 1000 })
          .catch(() => '')) ?? ''
      ).trim();
    await until(async () => /^[0-9a-f]{32}$/.test(await read()), {
      budget: CODE,
    });
    invite = await read();
    if (ios) {
      // The page is the second device: it stays open and must show the vote.
      browserPage = page;
    } else {
      // Free the runner's CPU: the open page keeps reloading and a phone went offline.
      await context.close();
    }
  } else {
    // Phone A's own code, read from its page over the WebView debug socket.
    const read = async () => {
      const sockets = adb(phoneA, 'shell', 'cat', '/proc/net/unix').stdout;
      const socket = (sockets.match(/@(webview_devtools_remote_\d+)/) ?? [])[1];
      if (!socket) {
        notes.push(
          `no webview socket; pid ${adb(phoneA, 'shell', 'pidof', 'com.example.vote').stdout.trim() || 'none'}`,
        );
        return '';
      }
      adb(phoneA, 'forward', 'tcp:9222', `localabstract:${socket}`);
      try {
        const targets: CdpTarget[] = await (
          await fetch('http://127.0.0.1:9222/json', {
            signal: AbortSignal.timeout(3000),
          })
        ).json();
        const target = targets.find((t) => t.webSocketDebuggerUrl);
        if (!target) {
          notes.push('cdp: no page target');
          return '';
        }
        const text = await evaluateOverCdp(target.webSocketDebuggerUrl ?? '', {
          expression:
            "document.querySelector('code.invite')?.textContent ?? ''",
        });
        return String(text).trim();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        notes.push(`cdp: ${message.split('\n')[0]}`);
        return '';
      }
    };
    await until(async () => /^[0-9a-f]{32}$/.test(await read()), {
      budget: CODE,
    });
    invite = await read();
  }
  if (!/^[0-9a-f]{32}$/.test(invite)) return false;
  done();

  begin(8, {
    name: 'paste the code and Join (paste + Join)',
    kind: 'doc',
    wanted: 'the last phone to join and show the others connected',
  });
  const joiners = ios
    ? [phoneA]
    : topology === 'H'
      ? [phoneA, phoneB]
      : [phoneB];
  const lapStart = Date.now();
  function lap(what: string) {
    console.log(
      `  step 8 ${what}: ${Math.round((Date.now() - lapStart) / 1000)} s in`,
    );
  }
  // One phone after the other: the second looks the room up after the first has
  // announced it. Joined at the same moment, the phones can miss each other.
  const expect =
    topology === 'H' && !ios
      ? '2 other devices connected'
      : '1 other device connected';
  for (const [index, serial] of joiners.entries()) {
    if (!ios) {
      adb(serial, 'reconnect', 'offline');
      adb(serial, 'wait-for-device');
    }
    // The last phone to join also waits to see the others: one Maestro start, not two.
    const act = index === joiners.length - 1 ? 'joinwait' : 'join';
    const env = { INVITE: invite, EXPECT: expect };
    const { ok: joined } = await (ios
      ? maestroIos(serial, { act, env })
      : maestro(serial, { act, env }));
    lap(`${serial} ${act === 'joinwait' ? `shows "${expect}"` : 'joined'}`);
    if (!joined) {
      current.wanted = `${serial} to join and show "${expect}"`;
      return false;
    }
  }
  done();

  begin(9, {
    name: ios
      ? 'vote Tea on the iPhone, the browser page shows Tea (1) (vote)'
      : 'vote Tea on A, B shows Tea (1) (vote)',
    kind: 'doc',
    wanted: ios
      ? 'the browser page to show Tea (1)'
      : 'phone B to show Tea (1)',
  });
  // Android: B's Maestro starts now so its startup overlaps A's vote; A's run also checks A sees B.
  // iOS: the second device is the vote page in Chromium, which Playwright watches.
  const seen = ios ? undefined : maestro(phoneB, { act: 'see' });
  const voted = ios
    ? await maestroIos(phoneA, { act: 'vote', env: { EXPECT: expect } })
    : await maestro(phoneA, { act: 'vote', env: { EXPECT: expect } });
  if (voted.ok) console.log(`${ios ? 'the iPhone' : 'phone A'} shows Tea (1)`);
  const seenOk = ios
    ? await browserPage
        ?.getByText('Tea (1)')
        .first()
        .waitFor({ timeout: VOTE_IOS * 1000 })
        .then(
          () => true,
          () => false,
        )
    : (await seen)?.ok;
  if (seenOk)
    console.log(`${ios ? 'the browser page' : 'phone B'} shows Tea (1)`);
  if (!voted.ok || !seenOk) {
    current.wanted = ios
      ? `the iPhone to show "${expect}" and Tea (1), the browser page to show Tea (1)`
      : `A to show "${expect}" and Tea (1), B to show Tea (1)`;
    return false;
  }
  done();
  return true;
}

const result = await walk().catch((error) => {
  current.wanted = `${current.wanted} (${String(error.message).split('\n')[0]})`;
  return false;
});

interface AddHarnessOptions {
  total: number;
  runMs: number;
  commandsMs: number;
}

// The harness total plus one Maestro run's ms outside its commands.
function addHarness(options: AddHarnessOptions) {
  return options.total + Math.max(0, options.runMs - options.commandsMs);
}

interface DeveloperLineOptions {
  isIos: boolean;
  totalSeconds: number;
  harness: number;
}

// The developer-path line, iOS only.
function developerLine(options: DeveloperLineOptions) {
  return options.isIos
    ? `developer path ${developerPath({ totalSeconds: options.totalSeconds, harness: options.harness })} s`
    : undefined;
}

interface DeveloperPathOptions {
  totalSeconds: number;
  harness: number;
}

// Seconds a developer waits: the total minus the Maestro driver start-up.
function developerPath(options: DeveloperPathOptions) {
  return options.totalSeconds - Math.round(options.harness / 1000);
}

const total =
  Math.round((Date.now() - startedAt) / 1000) +
  (rows[0]?.n === 0 ? rows[0].s : 0);
const table = [
  `Two phones, ${platform}, topology ${topology}`,
  '',
  '| step | name | seconds | kind |',
  '| --- | --- | ---: | --- |',
  ...rows.map((r) => `| ${r.n} | ${r.name} | ${r.s} | ${r.kind} |`),
  `| | **total (goal ${GOAL})** | **${total}** | |`,
  '',
].join('\n');
if (process.env.GITHUB_STEP_SUMMARY)
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);

if (result) {
  console.log(`total ${total} s of ${GOAL} (stand-in steps: 4,5,6)`);
  const line = developerLine({
    isIos: ios,
    totalSeconds: total,
    harness: harnessMs,
  });
  if (line) console.log(line);
  if (total > GOAL)
    console.log(`::warning::Two-phone walk took ${total} s, over ${GOAL} s`);
  console.log('two phones: PASS');
} else {
  console.error(
    `two phones: FAIL at step ${current.n} ${current.name} after ${total} s: ${current.wanted}`,
  );
  for (const serial of ios ? [] : SERIALS) {
    const log = adb(serial, 'logcat', '-d').stdout ?? '';
    const lines = log.split('\n').filter((l) => /\[(sync|vote)\]/.test(l));
    console.error(
      `--- ${serial} [sync]/[vote] logcat (last ${LOG_LINES}) ---\n${tail(lines, { count: LOG_LINES })}`,
    );
  }
  console.error(`--- notes ---\n${tail(notes, { count: LOG_LINES })}`);
  console.error(
    `--- maestro (last ${LOG_LINES} lines) ---\n${tail(maestroLines, { count: LOG_LINES })}`,
  );
  for (const [index, emulator] of emulators.entries()) {
    console.error(
      `--- emulator ${index} output (last ${LOG_LINES} lines) ---\n${tail(emulator.lines, { count: LOG_LINES })}`,
    );
  }
  if (server)
    console.error(
      `--- npm run dev (last ${LOG_LINES} lines) ---\n${tail(server.lines, { count: LOG_LINES })}`,
    );
}

if (!ios) for (const serial of SERIALS) adb(serial, 'emu', 'kill');
for (const emulator of emulators) await stop(emulator.child);
await browser.close().catch(() => {});
if (server) await stop(server.child);
process.exit(result ? 0 : 1);
