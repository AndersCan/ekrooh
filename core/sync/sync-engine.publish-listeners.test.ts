import { describe, expect, it } from 'vite-plus/test';
import { createSyncWith, type SwarmPort, type Sync } from './sync-engine';

type Counts = Record<string, number>;

class FakeSwarm implements SwarmPort {
  keyPair = { publicKey: Buffer.alloc(32, 1) };
  on() {}
  join() {}
  leave() {}
  destroy() {}
}

function parse(raw: unknown): Counts | undefined {
  const isPlainObject =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw);
  if (!isPlainObject) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(raw).filter(([, count]) => typeof count === 'number'),
  );
}

function openSync(): Sync<Counts> {
  const [error, made] = createSyncWith<Counts>(
    { parse },
    { createSwarm: () => new FakeSwarm() },
  );
  const failed = error !== null || !made;
  if (failed) throw new Error('sync did not open');
  return made;
}

describe('sync engine local publish notifies onChange', () => {
  it('calls the listener when this device publishes a value', async () => {
    const sync = openSync();
    let calls = 0;
    sync.onChange(() => {
      calls++;
    });
    sync.publish({ tea: 1 });
    expect(sync.values()[0]?.value).toEqual({ tea: 1 });
    expect(calls).toBe(1);
    await sync.close();
  });

  it('stops calling the listener after it unsubscribes', async () => {
    const sync = openSync();
    let calls = 0;
    const off = sync.onChange(() => {
      calls++;
    });
    off();
    sync.publish({ tea: 2 });
    expect(calls).toBe(0);
    await sync.close();
  });
});
