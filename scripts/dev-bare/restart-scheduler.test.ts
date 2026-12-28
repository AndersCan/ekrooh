import { describe, expect, it } from 'vite-plus/test';
import {
  createRestartScheduler,
  type TimerOptions,
} from './restart-scheduler.ts';

interface TimerHandle {
  id: number;
}

interface PendingTimer {
  at: number;
  callback: () => void;
}

/** A clock whose timers fire only when `advance` moves time past them. */
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, PendingTimer>();

  function nextDue(target: number): [number, PendingTimer] | undefined {
    let best: [number, PendingTimer] | undefined;
    for (const entry of pending) {
      const [, timer] = entry;
      if (timer.at > target) continue;
      const isEarlier = best === undefined || timer.at < best[1].at;
      if (isEarlier) best = entry;
    }
    return best;
  }

  function setTimer(options: TimerOptions): TimerHandle {
    const id = nextId++;
    pending.set(id, { at: now + options.ms, callback: options.callback });
    return { id };
  }
  function clearTimer(timer: TimerHandle): void {
    pending.delete(timer.id);
  }
  function advance(ms: number): void {
    const target = now + ms;
    for (let due = nextDue(target); due !== undefined; due = nextDue(target)) {
      const [id, timer] = due;
      pending.delete(id);
      now = timer.at;
      timer.callback();
    }
    now = target;
  }
  return { now: () => now, setTimer, clearTimer, advance };
}

function setup() {
  const clock = fakeClock();
  let restarts = 0;
  const scheduler = createRestartScheduler({
    restart: () => {
      restarts++;
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, scheduler, restarts: () => restarts };
}

describe('createRestartScheduler', () => {
  it('restarts 50 ms after a build', () => {
    const { clock, scheduler, restarts } = setup();
    scheduler.schedule();
    clock.advance(49);
    expect(restarts()).toBe(0);
    clock.advance(1);
    expect(restarts()).toBe(1);
  });

  it('defers a build within 1 s of the last restart instead of dropping it', () => {
    const { clock, scheduler, restarts } = setup();
    scheduler.schedule();
    clock.advance(50);
    expect(restarts()).toBe(1);
    clock.advance(50);
    scheduler.schedule();
    clock.advance(949);
    expect(restarts()).toBe(1);
    clock.advance(1);
    expect(restarts()).toBe(2);
  });

  it('a newer build replaces the waiting restart', () => {
    const { clock, scheduler, restarts } = setup();
    scheduler.schedule();
    clock.advance(10);
    scheduler.schedule();
    clock.advance(49);
    expect(restarts()).toBe(0);
    clock.advance(1);
    expect(restarts()).toBe(1);
    clock.advance(5000);
    expect(restarts()).toBe(1);
  });

  it('restarts again for a build more than 1 s after the last restart', () => {
    const { clock, scheduler, restarts } = setup();
    scheduler.schedule();
    clock.advance(50);
    clock.advance(2000);
    scheduler.schedule();
    clock.advance(50);
    expect(restarts()).toBe(2);
  });
});
