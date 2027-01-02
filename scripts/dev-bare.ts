import { context } from 'esbuild';
import { type ChildProcess, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createRestartScheduler } from './dev-bare/restart-scheduler.ts';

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
let shuttingDown = false;
let restartChain = Promise.resolve();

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

const restartScheduler = createRestartScheduler<NodeJS.Timeout>({
  restart: () => {
    restartChain = restartChain.then(() => startBare());
  },
  now: () => Date.now(),
  setTimer: ({ callback, ms }) => setTimeout(callback, ms),
  clearTimer: (timer) => clearTimeout(timer),
});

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
              restartScheduler.schedule();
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
