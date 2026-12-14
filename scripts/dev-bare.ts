import { context } from 'esbuild';
import { type ChildProcess, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const outFile = 'core/main.core.gen.js';
/** The dev backend (`mode=dev`: auth off, port 8080) still refuses page
 * origins it was not told about, so allow the Vite dev server explicitly. Its
 * port is pinned in `examples/web/vite.config.ts`. */
const devArgs = [
  'mode=dev',
  'origin=http://localhost:5173',
  'origin=http://127.0.0.1:5173',
];
const require = createRequire(import.meta.url);
const bareExecutable: string = require('bare-runtime')();

let bareProcess: ChildProcess | undefined;
let restartTimer: NodeJS.Timeout | undefined;
let shuttingDown = false;
let restartChain = Promise.resolve();
let lastRestartAt = 0;

function log(message: string): void {
  console.log(`[dev:bare] ${message}`);
}

function stopBare(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!bareProcess) return resolve();
    const processToStop = bareProcess;
    bareProcess = undefined;
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      resolve();
    };

    processToStop.once('exit', () => finish());
    processToStop.kill('SIGTERM');

    setTimeout(() => {
      if (finished) return;
      processToStop.kill('SIGKILL');
      setTimeout(() => finish(), 500);
    }, 1200);
  });
}

async function startBare(): Promise<void> {
  await stopBare();
  if (shuttingDown) return;

  bareProcess = spawn(bareExecutable, [outFile, ...devArgs], {
    stdio: 'inherit',
  });
  log(`Started Bare process (pid=${bareProcess.pid ?? 'unknown'}).`);

  bareProcess.on('exit', (code, signal) => {
    if (bareProcess && code !== 0 && !shuttingDown) {
      log(
        `Bare exited unexpectedly (code=${code}, signal=${signal ?? 'none'})`,
      );
    }
  });
}

function scheduleRestart(): void {
  const now = Date.now();
  if (now - lastRestartAt < 1000) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    lastRestartAt = Date.now();
    restartChain = restartChain.then(() => startBare());
  }, 50);
}

async function main(): Promise<void> {
  const buildContext = await context({
    entryPoints: ['core/main.core.ts'],
    outfile: outFile,
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'esm',
    logLevel: 'info',
    plugins: [
      {
        name: 'restart-bare-on-build',
        setup(build) {
          build.onEnd((result) => {
            if (result.errors.length === 0) {
              scheduleRestart();
            } else {
              log('Build failed; skipping Bare restart.');
            }
          });
        },
      },
    ],
  });

  await buildContext.watch();
  log(
    'Watching core/main.core.ts and restarting Bare after successful rebuilds.',
  );

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('Shutting down...');
    if (restartTimer) clearTimeout(restartTimer);
    await stopBare();
    await buildContext.dispose();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

void main().catch(async (error) => {
  console.error('[dev:bare] Fatal error:', error);
  await stopBare();
  process.exit(1);
});
