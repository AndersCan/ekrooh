#!/usr/bin/env node
/**
 * Smoke test for the built desktop app (macOS .app or Linux tarball dir) (`npm run build:desktop` first).
 *
 * Launches TWO host instances side by side with separate storage dirs and
 * asserts, for each:
 *   - the backend hands off over its pipe and serves the web app, on its own
 *     port,
 *   - the real webview connects and redeems the one-time bootstrap nonce
 *     (replaying it then answers 409, ADR 0003),
 *   - the storage dir is user-only and holds no `handoff.json` (the session
 *     token never touches disk),
 *   - auth is on: a gated route (`GET /logs`) without the cookie is a 401.
 * Then:
 *   - a second launch on a storage dir already in use is a no-op (exit 0,
 *     no second backend),
 *   - a host whose backend dies keeps its window (error page) instead of
 *     vanishing,
 *   - SIGKILLing a host takes its backend down too (stdin-EOF parent-death
 *     detection).
 *
 * The hosts copy the handoff they receive to a file through the
 * `EKROOH_TEST_HANDOFF_COPY` test hook; nothing else exposes the nonce. The
 * hook is compiled in only with `zig build -Dtest-hooks=true`, so this script
 * builds its own host with it (into a temp dir) and runs that against the
 * built app's resources. It first checks the shipped host does NOT contain the
 * hook.
 *
 * Usage: node scripts/smoke-desktop.ts
 */
import type { ChildProcess } from 'node:child_process';
import { spawn, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'examples/desktop-app/dist');
const layout =
  process.platform === 'darwin'
    ? { dir: 'Ekrooh.app/Contents', host: 'MacOS', res: 'Resources' }
    : {
        dir: `ekrooh-linux-${process.arch}`,
        host: 'bin',
        res: 'resources',
      };
const shippedHost = path.join(dist, layout.dir, layout.host, 'ekrooh');
const resources = path.join(dist, layout.dir, layout.res);
const bare = path.join(resources, 'bare');
const hookEnv = 'EKROOH_TEST_HANDOFF_COPY';

/** How long the page gets to log in once the webview has connected. */
const redeemGraceMs = 5_000;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
function fail(msg: string): never {
  throw new Error(msg);
}

interface Handoff {
  origin: string;
  bootstrap: string;
}

interface Instance {
  name: string;
  storage: string;
  handoffCopy: string;
  child: ChildProcess;
  exited: Promise<Exit>;
  backend: number;
}

interface LaunchOptions {
  storage?: string;
}

type Result<T> = { ok: true; value: T } | { ok: false };

interface UntilOptions<T> {
  fn: () => T | Promise<T>;
  timeoutMs?: number;
}

interface LinesOptions {
  args: string[];
  run?: ExecRun;
}

type ExecRun = (
  cmd: string,
  args: string[],
  options: { encoding: 'utf8' },
) => string;

interface Exit {
  code: ChildProcess['exitCode'];
  signal: ChildProcess['signalCode'];
}

/** Polls `fn` until it returns a truthy value. `fn` signals "not ready yet" by
 * returning falsy or throwing; use `fail` outside of it for hard failures. */
async function until<T>(label: string, options: UntilOptions<T>): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 30_000);
  for (;;) {
    const result: Result<T> = await Promise.resolve()
      .then(options.fn)
      .then(
        (value): Result<T> => ({ ok: true, value }),
        (): Result<T> => ({ ok: false }),
      );
    if (result.ok && result.value) return result.value;
    if (Date.now() > deadline) fail(`timed out waiting for ${label}`);
    await sleep(200);
  }
}

const unsafeExecFileSync: ExecRun = execFileSync;

function lines(cmd: string, options: LinesOptions): string[] {
  const run = options.run ?? unsafeExecFileSync;
  try {
    return run(cmd, options.args, { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  } catch {
    return []; // pgrep / lsof exit 1 on no match
  }
}

function alive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function backendsOf(hostPid: number | undefined): number[] {
  return lines('pgrep', { args: ['-P', String(hostPid), '-f', bare] }).map(
    Number,
  );
}

/** Pids holding an established TCP connection to `port` (both ends). */
function connectedPids(port: number): number[] {
  const pids: number[] = [];
  const found = lines('lsof', {
    args: ['-nP', `-iTCP:${port}`, '-sTCP:ESTABLISHED', '-Fp'],
  });
  for (const line of found) {
    if (line.startsWith('p')) pids.push(Number(line.slice(1)));
  }
  return pids;
}

const instances: Instance[] = [];
const tmp = mkdtempSync(path.join(tmpdir(), 'ekrooh-desktop-smoke-'));

// The shipped host must not honour the test hook (it would write the live
// nonce to any path named in the environment).
if (readFileSync(shippedHost).includes(hookEnv)) {
  console.error(`FAIL: ${shippedHost} contains the ${hookEnv} test hook`);
  process.exit(1);
}
console.log('ok: the shipped host has no handoff-copy test hook');

// Same source, plus the hook; resources come from the built app.
console.log('Building a test-hook host for the smoke run...');
execFileSync(
  'zig',
  [
    'build',
    '-Doptimize=ReleaseSafe',
    '-Dtest-hooks=true',
    '--prefix',
    path.join(tmp, 'host'),
  ],
  { cwd: path.join(root, 'examples/desktop-app'), stdio: 'inherit' },
);
const host = path.join(tmp, 'host/bin/ekrooh');

function launch(name: string, options: LaunchOptions = {}): Instance {
  const storage = options.storage ?? path.join(tmp, name);
  const handoffCopy = path.join(tmp, `${name}.handoff.json`);
  const child = spawn(host, ['--resources', resources, '--storage', storage], {
    stdio: 'inherit',
    env: { ...process.env, [hookEnv]: handoffCopy },
  });
  const exited = new Promise<Exit>((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal })),
  );
  const inst = { name, storage, handoffCopy, child, exited, backend: 0 };
  instances.push(inst);
  return inst;
}

async function handoff(inst: Instance): Promise<Handoff> {
  const info = await until(`${inst.name} handoff`, {
    fn: (): Handoff => JSON.parse(readFileSync(inst.handoffCopy, 'utf8')),
  });
  const pids = backendsOf(inst.child.pid);
  if (pids.length !== 1) {
    fail(`${inst.name}: expected one backend, got ${pids.length}`);
  }
  inst.backend = pids[0];
  return info;
}

try {
  const a = launch('a');
  const b = launch('b');
  const [ha, hb] = [await handoff(a), await handoff(b)];

  if (ha.origin === hb.origin) fail(`both instances bound ${ha.origin}`);

  const pairs: [Instance, Handoff][] = [
    [a, ha],
    [b, hb],
  ];
  for (const [inst, handoffInfo] of pairs) {
    const mode = statSync(inst.storage).mode & 0o777;
    if (mode & 0o077) fail(`${inst.name}: storage is mode ${mode.toString(8)}`);
    if (existsSync(path.join(inst.storage, 'handoff.json'))) {
      fail(`${inst.name}: handoff.json written to disk`);
    }

    // Probing /login with the nonce would spend it if the page had not yet,
    // so first wait, without touching the server, for the webview's network
    // process to connect; then give the page a grace period and probe once.
    // A 409 can then only mean the page redeemed it; a 200 means it did not.
    const port = Number(new URL(handoffInfo.origin).port);
    await until(`${inst.name} webview to connect`, {
      fn: () =>
        connectedPids(port).some(
          (pid) => pid !== inst.backend && pid !== process.pid,
        ),
    });
    await sleep(redeemGraceMs);
    const response = await fetch(`${handoffInfo.origin}/login`, {
      method: 'POST',
      body: handoffInfo.bootstrap,
    });
    if (response.status !== 409) {
      fail(
        `${inst.name}: replaying the nonce answered ${response.status}, not 409; the page did not redeem it within ${redeemGraceMs}ms`,
      );
    }

    const page = await fetch(`${handoffInfo.origin}/`);
    if (!page.ok) fail(`${inst.name}: GET / -> ${page.status}`);
    // core/desktop.core.ts forces auth on: a gated route without the session
    // cookie is refused (docs/security.md §1).
    const gated = await fetch(`${handoffInfo.origin}/logs`);
    if (gated.status !== 401) {
      fail(
        `${inst.name}: GET /logs without a session -> ${gated.status}, not 401`,
      );
    }
    console.log(
      `ok: ${inst.name} serving ${handoffInfo.origin}, nonce redeemed by page`,
    );
  }

  const dup = launch('a-again', { storage: a.storage });
  const dupExit = await Promise.race([dup.exited, sleep(10_000)]);
  if (!dupExit) fail('second launch on a busy storage dir did not exit');
  if (dupExit.code !== 0) fail(`second launch exited ${dupExit.code}, not 0`);
  if (backendsOf(a.child.pid).length !== 1) fail('a lost its backend');
  console.log('ok: second launch on the same storage is a no-op');

  process.kill(b.backend, 'SIGKILL');
  await sleep(2_000);
  if (!alive(b.child.pid)) fail('b: host exited when its backend died');
  console.log('ok: host survives its backend dying (error page)');

  for (const inst of instances) inst.child.kill('SIGKILL');
  await until('backends to exit after host SIGKILL', {
    fn: () => instances.every((inst) => !inst.backend || !alive(inst.backend)),
    timeoutMs: 10_000,
  });
  console.log('ok: no orphan backends after host SIGKILL');
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`FAIL: ${message}`);
  for (const inst of instances) {
    const log = path.join(inst.storage, 'backend.log');
    if (existsSync(log)) {
      console.error(
        `--- ${inst.name} backend.log ---\n${readFileSync(log, 'utf8')}`,
      );
    }
  }
  process.exitCode = 1;
} finally {
  for (const inst of instances) {
    inst.child.kill('SIGKILL');
    if (inst.backend && alive(inst.backend))
      process.kill(inst.backend, 'SIGKILL');
  }
  rmSync(tmp, { recursive: true, force: true });
}
