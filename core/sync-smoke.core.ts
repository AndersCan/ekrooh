import fs from 'bare-fs';
import path from 'bare-path';
import DHT from 'hyperdht';
import Hyperswarm from 'hyperswarm';
import UDX from 'udx-native';
import type { Either } from './messages/types';
import { err } from './messages/errors';
import { createInviteCode } from './sync/invite';
import { createSyncWith, type Sync, type SwarmPort } from './sync/sync-engine';

/** Global provided by the Bare runtime. */
declare const Bare: { argv?: string[]; exit(code: number): void };

/**
 * Two-peer smoke for `@ekrooh/bare/sync` under `bare` on a local DHT. S1:
 * values exchange. S2: a restarted device keeps room and value. S3: a bad
 * invite is an error. S4: a device that left a room is not counted or sent
 * values there, either way round. Prints `[sync-smoke] ok` or exits 1.
 * Config: `<dir>` (a directory with `a/` and `b/` subdirectories).
 */
type Counts = Record<string, number>;
const parse = (raw: unknown): Counts | undefined =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Counts)
    : undefined;

const CONNECT_BUDGET = 30_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(label: string, ms: number, check: () => boolean) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`${label} timed out`);
    await sleep(100);
  }
}

async function reservePort(): Promise<number> {
  const socket = new UDX().createSocket();
  socket.bind(0, '127.0.0.1');
  const port = socket.address().port;
  await socket.close();
  return port;
}

type LeaveRound = {
  room: string;
  leaver: Sync<Counts>;
  stayer: Sync<Counts>;
  round: number;
};

interface SeesOptions {
  sync: Sync<Counts>;
  expected: number;
}

function sees(options: SeesOptions) {
  return options.sync
    .values()
    .some((entry) => entry.value.n === options.expected);
}

/** `leaver` joins a new room, then comes back to `room`; `stayer` stays in
 * `room`. `round` makes each round's values unique. */
async function leaveAndReturn(
  options: LeaveRound,
): Promise<Either<Error, true>> {
  const { room, leaver, stayer, round } = options;
  const [leaveError] = leaver.join(createInviteCode());
  if (leaveError !== null) return [leaveError, null];
  const leftValue = 100 + round;
  const stayedValue = 200 + round;
  leaver.publish({ n: leftValue });
  stayer.publish({ n: stayedValue });
  let tick = 0;
  while (tick < 10) {
    await sleep(1000);
    if (leaver.connected() !== 0 || stayer.connected() !== 0) {
      return err(
        'app.sync-smoke/s4-failed',
        `S4 round ${round} still connected after leaving`,
      );
    }
    tick++;
  }
  if (
    sees({ sync: leaver, expected: stayedValue }) ||
    sees({ sync: stayer, expected: leftValue })
  ) {
    return err(
      'app.sync-smoke/s4-failed',
      `S4 round ${round} got a value from the room it left`,
    );
  }
  const [backError] = leaver.join(room);
  if (backError !== null) return [backError, null];
  await until(
    `S4 round ${round} rejoin`,
    CONNECT_BUDGET * 2,
    () => leaver.connected() === 1 && stayer.connected() === 1,
  );
  await until(
    `S4 round ${round} values`,
    CONNECT_BUDGET,
    () =>
      sees({ sync: leaver, expected: stayedValue }) &&
      sees({ sync: stayer, expected: leftValue }),
  );
  return [null, true];
}

function resolveDir(): string {
  const argv =
    typeof Bare !== 'undefined' && Array.isArray(Bare.argv) ? Bare.argv : [];
  const dir = argv.find((a) => {
    try {
      return fs.statSync(path.join(a, 'a')).isDirectory();
    } catch {
      return false;
    }
  });
  if (dir === undefined) throw new Error('expected <dir> containing a/ and b/');
  return dir;
}

function totalOf(sync: Sync<Counts>): number {
  return sync.values().reduce((sum, v) => sum + (v.value.n ?? 0), 0);
}

async function run(): Promise<Either<Error, true>> {
  const dir = resolveDir();
  const port = await reservePort();
  const bootstrap = [{ host: '127.0.0.1', port }];
  const bootstrapper = DHT.bootstrapper(port, '127.0.0.1');
  await bootstrapper.ready();
  // A joiner looks the room up once; the room must be announced before it
  // joins, so the smoke flushes the first device explicitly.
  const swarms: Record<string, { flush(): Promise<void> }> = {};
  const make = (name: string, room?: string) => {
    const [error, sync] = createSyncWith<Counts>(
      { storage: path.join(dir, name), parse },
      {
        createSwarm: (seed) => {
          const swarm = new Hyperswarm({ seed, bootstrap, maxPeers: 16 });
          swarms[name] = swarm;
          return swarm as SwarmPort;
        },
      },
    );
    if (error !== null) throw error;
    if (room !== undefined) {
      const [joinError] = sync.join(room);
      if (joinError !== null) throw joinError;
    }
    return sync;
  };

  const a = make('a');
  await swarms.a?.flush();
  let b = make('b', a.invite());
  try {
    // S3
    const [bad] = a.join('not a code');
    if (bad?.code !== 'sync/bad-invite') throw new Error('S3 failed');

    // S1
    a.publish({ n: 1 });
    b.publish({ n: 2 });
    await until(
      'S1 exchange',
      CONNECT_BUDGET,
      () => totalOf(a) === 3 && totalOf(b) === 3,
    );

    // S2
    const room = b.invite();
    const bPeer = b.values().find((v) => v.self)?.peer;
    await b.close();
    b = make('b');
    if (b.invite() !== room) throw new Error('S2 room not kept');
    const restored = b.values();
    if (
      restored.length !== 1 ||
      restored[0]?.self !== true ||
      restored[0]?.value.n !== 2
    ) {
      throw new Error(`S2 value not restored: ${JSON.stringify(restored)}`);
    }
    b.publish({ n: 5 });
    if (b.values()[0]?.peer !== bPeer) throw new Error('S2 peer id changed');
    await until('S2 reconnect', CONNECT_BUDGET * 2, () => totalOf(a) === 6);
    if (a.values().length !== 2) {
      throw new Error(`S2 expected 2 values, got ${a.values().length}`);
    }

    /* S4: whichever device dialled, the one that leaves gets no count and no
     * value from the room it left, and both are back once it rejoins. */
    const roomCode = a.invite();
    const [leftError] = await leaveAndReturn({
      room: roomCode,
      leaver: b,
      stayer: a,
      round: 0,
    });
    if (leftError !== null) return [leftError, null];
    const [returnedError] = await leaveAndReturn({
      room: roomCode,
      leaver: a,
      stayer: b,
      round: 1,
    });
    if (returnedError !== null) return [returnedError, null];
    console.log('[sync-smoke] ok');
    return [null, true];
  } finally {
    await a.close();
    await b.close();
    await bootstrapper.destroy().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const [failure] = await run().catch(
    (thrown: unknown): Either<Error, true> => [
      thrown instanceof Error ? thrown : new Error(String(thrown)),
      null,
    ],
  );
  if (failure === null) {
    Bare.exit(0);
    return;
  }
  console.error(`[sync-smoke] failed: ${failure.message}`);
  Bare.exit(1);
}

void main();
