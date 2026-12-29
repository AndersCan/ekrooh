import { EventEmitter } from 'node:events';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { createWorkletRuntime } from './runtime';

/** A stubbed `Bare`; `idle` is present only when `withIdle` is set. */
function fakeBare(withIdle: boolean) {
  const argv: string[] = [];
  const idle = { calls: 0 };
  const bare = withIdle
    ? Object.assign(new EventEmitter(), {
        argv,
        idle: () => {
          idle.calls += 1;
        },
      })
    : Object.assign(new EventEmitter(), { argv });
  return { bare, idle };
}

function closeRuntime(runtime: ReturnType<typeof createWorkletRuntime>) {
  return new Promise<void>((resolve) => runtime.close(() => resolve()));
}

describe('the runtime idles Bare 5 s after suspend', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('calls Bare.idle once at 5 s and not before', () => {
    const { bare, idle } = fakeBare(true);
    vi.stubGlobal('Bare', bare);
    const runtime = createWorkletRuntime({});

    bare.emit('suspend', 0);
    vi.advanceTimersByTime(4_999);
    expect(idle.calls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(idle.calls).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(idle.calls).toBe(1);

    void closeRuntime(runtime);
  });

  it('a second suspend restarts the 5 s wait', () => {
    const { bare, idle } = fakeBare(true);
    vi.stubGlobal('Bare', bare);
    const runtime = createWorkletRuntime({});

    bare.emit('suspend', 0);
    vi.advanceTimersByTime(4_000);
    bare.emit('suspend', 0);
    vi.advanceTimersByTime(4_000);
    expect(idle.calls).toBe(0);
    vi.advanceTimersByTime(1_000);
    expect(idle.calls).toBe(1);

    void closeRuntime(runtime);
  });

  it('does not idle after an early idle from the app', () => {
    const { bare, idle } = fakeBare(true);
    vi.stubGlobal('Bare', bare);
    const runtime = createWorkletRuntime({});

    bare.emit('suspend', 0);
    bare.emit('idle');
    vi.advanceTimersByTime(10_000);
    expect(idle.calls).toBe(0);

    void closeRuntime(runtime);
  });

  it('does not idle after resume', () => {
    const { bare, idle } = fakeBare(true);
    vi.stubGlobal('Bare', bare);
    const runtime = createWorkletRuntime({});

    bare.emit('suspend', 0);
    vi.advanceTimersByTime(2_000);
    bare.emit('resume');
    vi.advanceTimersByTime(10_000);
    expect(idle.calls).toBe(0);

    void closeRuntime(runtime);
  });

  it('does not idle after the runtime is closed', async () => {
    const { bare, idle } = fakeBare(true);
    vi.stubGlobal('Bare', bare);
    const runtime = createWorkletRuntime({});

    bare.emit('suspend', 0);
    await closeRuntime(runtime);
    vi.advanceTimersByTime(10_000);
    expect(idle.calls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(bare.listenerCount('idle')).toBe(0);
    expect(bare.listenerCount('suspend')).toBe(0);
  });

  it('sets no timer where Bare.idle is missing', () => {
    const { bare } = fakeBare(false);
    vi.stubGlobal('Bare', bare);
    const runtime = createWorkletRuntime({});

    bare.emit('suspend', 0);
    expect(vi.getTimerCount()).toBe(0);

    void closeRuntime(runtime);
  });
});
