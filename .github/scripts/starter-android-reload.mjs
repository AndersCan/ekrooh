#!/usr/bin/env node
/**
 * Android reload: runs the debug vote app on a booted emulator with
 * `npm run dev` running, votes Tea, edits src/render.ts and waits for Tea [1]
 * (page from the dev server, reloaded on save, vote kept), then edits
 * worklet/vote-plugin.ts (+ 1 becomes + 2) and passes only when the emulator
 * shows Tea [1] after the backend restart and Tea [3] after one click, then
 * after the app is closed and reopened. CI runs it in the Starter / android
 * reload job; by hand: boot an emulator, put adb on PATH, `npm ci` at the repo root, `npm ci && npm run sync` and
 * `cd android && ./gradlew assembleDebug` in a fresh starter copy, then
 * `node .github/scripts/starter-android-reload.mjs <starter dir>`.
 * It reads the starter's button names: renaming them means updating this file.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import path from 'node:path';
import { attachTry, reopenCheck, within } from './starter-android-attach.mjs';

// Budgets in seconds. Every wait is on what the page shows, never a sleep.
const DEV = 90;
const INSTALL = 120;
const ATTACH = 120;
const DEVPAGE = 60;
const VOTE = 15;
const RELOAD = 20;
const WORKLET = 30;
const REOPEN = 90; // the app closed, started and attached again
const REOPEN_PAGE = 30; // Tea [3] on the reopened page
const OVERALL = 610; // the budgets above add up to 605 s (both WORKLET waits)
const KILL_GRACE_MS = 5000;
const ATTEMPT_MS = 15000; // one attach try; a hung adb call must not eat the budget
const REPORT_ADB_MS = 20000;
const LOG_LINES = 60;
const PKG = 'com.example.vote';

function usage(message) {
  console.error(message);
  process.exit(2);
}

const dir = process.argv[2];
// Optional: where the failure files go (the workflow uploads them).
const reportDir = process.argv[3];
if (!dir || !fs.existsSync(path.join(dir, 'package.json'))) {
  usage('usage: node .github/scripts/starter-android-reload.mjs <starter-dir>');
}
const apk = path.join(dir, 'android/app/build/outputs/apk/debug/app-debug.apk');
if (!fs.existsSync(apk)) usage(`${apk} not found: run assembleDebug first`);
let _android;
try {
  ({ _android } = await import('@playwright/test'));
} catch {
  usage('Playwright not found: run npm ci at the repo root');
}

const startedAt = Date.now();
const seconds = () => Math.round((Date.now() - startedAt) / 1000);
let stage;
let wanted;
let stageStartedAt;

function begin(name, what) {
  stage = name;
  wanted = what;
  stageStartedAt = Date.now();
}

function passed() {
  const took = Math.round((Date.now() - stageStartedAt) / 1000);
  console.log(`ok ${stage} (${took} s)`);
}

async function until(check, budget) {
  const deadline = Date.now() + budget * 1000;
  while (Date.now() < deadline) {
    if (await check()) return true;
    // Gap between two checks of what the page shows; not a wait for a result.
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

// Runs the dev script directly: npm does not pass SIGTERM on to it, which
// would leave the dev server and Bare running after the check.
const lines = [];
const server = { exited: /** @type {string | null} */ (null), ready: false };
const child = spawn('node', ['scripts/dev.mjs'], {
  cwd: dir,
  stdio: ['ignore', 'pipe', 'pipe'],
});
for (const stream of [child.stdout, child.stderr]) {
  readline.createInterface({ input: stream }).on('line', (line) => {
    lines.push(line);
    if (line.includes('vote ready:')) server.ready = true;
  });
}
child.on('exit', (code, signal) => {
  server.exited = `exit code ${code ?? signal}`;
});

async function stopServer() {
  if (server.exited) return;
  const done = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
  await done;
  clearTimeout(timer);
}

const adb = (...args) =>
  execFileSync('adb', args, {
    encoding: 'utf8',
    timeout: INSTALL * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
// The failure report must print even when adb is wedged.
const adbQuick = (...args) =>
  execFileSync('adb', args, {
    encoding: 'utf8',
    timeout: REPORT_ADB_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
let page = null;
let attachError = '(no attempt finished)';
// The page's console output, printed with a failure: what the page got back.
const consoleLines = [];

async function resetAttach(device) {
  await within(ATTEMPT_MS, device.close()).catch(() => {});
  try {
    adbQuick('shell', 'am', 'force-stop', PKG);
    adbQuick('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
  } catch (error) {
    return String(error.message).split('\n')[0];
  }
  return '';
}

async function buttonShown(name) {
  return page
    .getByRole('button', { name, exact: true })
    .isVisible()
    .catch(() => false);
}

// The invite code comes from the backend: a shown code means the backend answered.
async function inviteShown() {
  const text = await page
    .locator('code.invite')
    .textContent({ timeout: 1000 })
    .catch(() => '');
  return /^[0-9a-f]{32}$/.test((text ?? '').trim());
}

// Sets `page` to the debug WebView's page once an attach try gets one.
async function attachPage(budget) {
  const attached = await until(async () => {
    const got = await attachTry({
      android: _android,
      pkg: PKG,
      attemptMs: ATTEMPT_MS,
      resetAttach,
    });
    if (got.error) attachError = got.error;
    if (got.page) page = got.page;
    return Boolean(got.page);
  }, budget);
  if (attached) {
    page.on('console', (message) => {
      const kind = message.type();
      const text = message.text();
      consoleLines.push(`${kind}: ${text}`);
    });
  }
  return attached;
}

async function run() {
  begin('dev', '"npm run dev" to print "vote ready:"');
  const up = await until(() => server.ready || server.exited, DEV);
  if (server.exited) {
    wanted = `the dev server to keep running (${server.exited})`;
    return false;
  }
  if (!up) return false;
  passed();

  begin('install', 'the debug APK to install and start');
  /** A rerun on the same emulator keeps the last run's votes: clear them so the
   * page starts at Tea (0). A first run has no app data yet, so pm fails: ignore it. */
  try {
    adb('shell', 'pm', 'clear', PKG);
  } catch {
    /* not installed yet */
  }
  adb('install', '-r', apk);
  adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
  passed();

  begin('attach', 'Playwright to read the debug WebView');
  if (!(await attachPage(ATTACH))) return false;
  passed();

  begin(
    'devpage',
    'the page from http://10.0.2.2:5173/ showing Tea (0) and an invite code',
  );
  const shown = await until(
    async () =>
      page.url().startsWith('http://10.0.2.2:5173/') &&
      (await buttonShown('Tea (0)')) &&
      (await inviteShown()),
    DEVPAGE,
  );
  if (!shown) return false;
  passed();

  begin('vote', 'Tea (1) after one click');
  await page.getByRole('button', { name: 'Tea (0)', exact: true }).click();
  if (!(await until(() => buttonShown('Tea (1)'), VOTE))) return false;
  passed();

  begin('reload', 'Tea [1] on the emulator after saving src/render.ts');
  const file = path.join(dir, 'src/render.ts');
  const before = '`${option.label} (${option.votes})`';
  const source = fs.readFileSync(file, 'utf8');
  if (source.split(before).length !== 2) {
    wanted = `${before} exactly once in src/render.ts`;
    return false;
  }
  fs.writeFileSync(
    file,
    source.replace(before, () => '`${option.label} [${option.votes}]`'),
  );
  // Fresh read of the page each poll: a full reload replaces the document.
  if (!(await until(() => buttonShown('Tea [1]'), RELOAD))) return false;
  passed();

  begin(
    'worklet',
    'Tea [1], then Tea [3] after one click, once worklet/ is saved',
  );
  const plugin = path.join(dir, 'worklet/vote-plugin.ts');
  const step = '(mine.get(args.id) ?? 0) + 1';
  const pluginSource = fs.readFileSync(plugin, 'utf8');
  if (pluginSource.split(step).length !== 2) {
    wanted = `${step} exactly once in worklet/vote-plugin.ts`;
    return false;
  }
  const running = () =>
    lines.filter((line) =>
      line.includes('[vote] worklet running on this computer'),
    ).length;
  const seen = running();
  /** Tea [1] is already on screen before the save, so wait for a reloaded page:
   * it has lost this mark. */
  await page.evaluate(() => {
    window.beforeSave = true;
  });
  fs.writeFileSync(
    plugin,
    pluginSource.replace(step, () => step.replace('+ 1', '+ 2')),
  );
  /** The restarted backend restores this device's own Tea (1) on a fresh page. */
  const reloaded = await until(async () => {
    if (running() <= seen) return false;
    // A reload in progress destroys the page context: the evaluate throws, so poll again.
    if (await page.evaluate(() => window.beforeSave).catch(() => true)) {
      return false;
    }
    return buttonShown('Tea [1]');
  }, WORKLET);
  if (!reloaded) return false;
  // The app loads the page only after the new backend answers: one click counts.
  await page.getByRole('button', { name: 'Tea [1]', exact: true }).click();
  if (!(await until(() => buttonShown('Tea [3]'), WORKLET))) return false;
  passed();

  // Try it: close and reopen the app; Tea [3] must come back with no vote.
  begin('reopen', 'Tea [3] after the app is closed and opened again');
  const reopened = await reopenCheck({
    android: _android,
    attemptMs: ATTEMPT_MS,
    resetAttach,
    attach: () => attachPage(REOPEN),
    restored: () =>
      until(
        async () =>
          page.url().startsWith('http://10.0.2.2:5173/') &&
          (await buttonShown('Tea [3]')),
        REOPEN_PAGE,
      ),
  });
  if (!reopened.ok) {
    wanted = `${wanted} (${reopened.reason})`;
    return false;
  }
  passed();
  return true;
}

/**
 * @typedef {object} SaveArtifactsOptions
 * @property {string} dir where the workflow uploads the failure files from
 * @property {string} report the failure report, written as attach-log.txt
 */

/**
 * Writes the failure files the workflow uploads: the report, the unfiltered
 * logcat and a screenshot of the device as it was left.
 * @param {SaveArtifactsOptions} options
 */
function saveArtifacts(options) {
  const target = options.dir;
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'attach-log.txt'), options.report);
  try {
    fs.writeFileSync(path.join(target, 'logcat.txt'), adbQuick('logcat', '-d'));
  } catch (error) {
    const reason = String(error.message).split('\n')[0];
    fs.writeFileSync(
      path.join(target, 'logcat.txt'),
      `adb logcat failed: ${reason}\n`,
    );
  }
  try {
    fs.writeFileSync(
      path.join(target, 'screen.png'),
      execFileSync('adb', ['exec-out', 'screencap', '-p'], {
        timeout: REPORT_ADB_MS,
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
  } catch {
    /* no screenshot: the other files still upload */
  }
}

// Overall cap: fail at whatever stage is current.
const result = await Promise.race([
  run().catch((error) => {
    wanted = `${wanted} (${error.message.split('\n')[0]})`;
    return false;
  }),
  new Promise((resolve) => setTimeout(() => resolve(false), OVERALL * 1000)),
]);

if (result) {
  console.log('starter android reload: PASS');
} else {
  let pageText = '(no page yet)';
  let pageUrl = '(no page yet)';
  if (page) {
    pageUrl = page.url();
    pageText = await page
      .locator('#app')
      .innerText({ timeout: 2000 })
      .then((text) => text.replace(/\s*\n\s*/g, ' | '))
      .catch(() => '(page not readable)');
  }
  let logcat = '(adb logcat failed)';
  let appLog = '(adb logcat failed)';
  let adbState = '(adb not answering)';
  try {
    const sockets = adbQuick('shell', 'cat', '/proc/net/unix')
      .split('\n')
      .filter((line) => line.includes('devtools_remote'));
    adbState = `${adbQuick('devices').trim()}\ndevtools sockets: ${sockets.length}`;
  } catch (error) {
    adbState += ` ${String(error.message).split('\n')[0]}`;
  }
  try {
    logcat = adbQuick(
      'logcat',
      '-d',
      '-s',
      'BARE_KOTLIN:*',
      'chromium:*',
      '*:E',
    )
      .split('\n')
      .slice(-LOG_LINES)
      .join('\n');
  } catch (error) {
    logcat += ` ${String(error.message).split('\n')[0]}`;
  }
  try {
    appLog = adbQuick('logcat', '-d', '-s', 'BARE_KOTLIN:*')
      .split('\n')
      .slice(-LOG_LINES)
      .join('\n');
  } catch (error) {
    appLog += ` ${String(error.message).split('\n')[0]}`;
  }
  let consoleText = '(none)';
  for (const line of consoleLines.slice(-LOG_LINES)) {
    consoleText = consoleText === '(none)' ? line : `${consoleText}\n${line}`;
  }
  let fullLog = '';
  if (stage === 'attach' || stage === 'reopen') {
    try {
      fullLog = `--- logcat unfiltered (last 200 lines) ---\n${adbQuick('logcat', '-d', '-t', '200')}\n`;
    } catch (error) {
      fullLog = `--- logcat unfiltered failed: ${String(error.message).split('\n')[0]}\n`;
    }
  }
  const report =
    `starter android reload: FAIL at ${stage} after ${seconds()} s: ${wanted}\n` +
    `page: ${pageText}\npage url: ${pageUrl}\n` +
    `--- page console (last ${LOG_LINES} lines) ---\n${consoleText}\n` +
    (stage === 'attach' || stage === 'reopen'
      ? `last attach error: ${attachError}\n`
      : '') +
    `--- adb ---\n${adbState}\n` +
    `--- logcat (last ${LOG_LINES} lines) ---\n${logcat}\n` +
    `--- app log BARE_KOTLIN (last ${LOG_LINES} lines) ---\n${appLog}\n` +
    fullLog +
    `--- node scripts/dev.mjs (last ${LOG_LINES} lines) ---\n${lines.slice(-LOG_LINES).join('\n')}`;
  console.error(report);
  if (reportDir) saveArtifacts({ dir: reportDir, report });
}

await stopServer();
process.exit(result ? 0 : 1);
