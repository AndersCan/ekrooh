/**
 * Decides when the dev Bare process restarts after a successful rebuild. A
 * restart waits `delayMs` after the build, and at least `minGapMs` after the
 * previous restart; a build that lands while a restart waits replaces it, so
 * a build within the gap is restarted, not dropped. Time and timers are
 * injected so the schedule is testable.
 */
export interface TimerOptions {
  callback: () => void;
  ms: number;
}

export interface RestartSchedulerOptions<Timer> {
  /** Restarts the Bare process. */
  restart: () => void;
  /** Current time in milliseconds. */
  now: () => number;
  setTimer: (options: TimerOptions) => Timer;
  clearTimer: (timer: Timer) => void;
  /** Wait after a build before restarting. Default 50. */
  delayMs?: number;
  /** Minimum gap between two restarts. Default 1000. */
  minGapMs?: number;
}

export interface RestartScheduler {
  /** Asks for a restart after a successful build. */
  schedule(): void;
}

export function createRestartScheduler<Timer>(
  options: RestartSchedulerOptions<Timer>,
): RestartScheduler {
  const delayMs = options.delayMs ?? 50;
  const minGapMs = options.minGapMs ?? 1000;
  let timer: Timer | undefined;
  let lastRestartAt = Number.NEGATIVE_INFINITY;

  return {
    schedule() {
      if (timer !== undefined) options.clearTimer(timer);
      const waitForGap = lastRestartAt + minGapMs - options.now();
      timer = options.setTimer({
        callback: () => {
          timer = undefined;
          lastRestartAt = options.now();
          options.restart();
        },
        ms: Math.max(delayMs, waitForGap),
      });
    },
  };
}
