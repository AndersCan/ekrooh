import type { EventEmitter } from 'node:events';

/**
 * Exit status for the harness launcher once its bare child has exited.
 * A child that exited normally keeps its code. A child killed by a signal has
 * no code: report 128 + signal number (the shell convention). Playwright reads
 * this status only until /health answers; a crash after that fails the run
 * through its failing tests. The signal table is passed in so the mapping
 * stays pure.
 */
export interface HarnessChildExit {
  code?: number;
  signal?: string;
}

export function harnessExitCode(
  child: HarnessChildExit,
  signalNumbers: Record<string, number>,
): number {
  if (child.code !== undefined) return child.code;
  if (child.signal === undefined) return 1;
  return 128 + (signalNumbers[child.signal] ?? 0);
}

export interface ExitWithChildOptions {
  exit: (status: number) => void;
  signals: Record<string, number>;
}

/**
 * Calls `exit` with the status {@link harnessExitCode} gives once `child`
 * exits. Node reports an absent code or signal as `null`, which is mapped to
 * `undefined` here.
 */
export function exitWithChild(
  child: EventEmitter,
  options: ExitWithChildOptions,
): void {
  child.on('exit', (code: number | undefined, signal: string | undefined) => {
    options.exit(
      harnessExitCode(
        { code: code ?? undefined, signal: signal ?? undefined },
        options.signals,
      ),
    );
  });
}
