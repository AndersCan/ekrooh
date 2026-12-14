import path from 'node:path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import {
  createSyncWith,
  type ConnPort,
  type Sync,
  type SwarmPort,
} from './sync-engine';
import { roomProof, topicForInvite } from './invite';
import { createFakeSyncFiles, type FakeSyncFiles } from './fake-sync-files';

type Handler = (...args: never[]) => void;

interface FakeConnOptions {
  remotePublicKey: Uint8Array;
  handshakeHash: Uint8Array;
}

class FakeConn implements ConnPort {
  remotePublicKey: Uint8Array;
  handshakeHash: Uint8Array;
  written: string[] = [];
  destroyed = false;
  rawBytesRead = 0;
  keepAlive = 0;
  handlers = new Map<string, Handler[]>();
  constructor(options: FakeConnOptions) {
    this.remotePublicKey = options.remotePublicKey;
    this.handshakeHash = options.handshakeHash;
  }
  write(data: string) {
    this.written.push(data);
  }
  on(event: string, cb: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb]);
  }
  emit(event: string, ...args: unknown[]) {
    for (const cb of this.handlers.get(event) ?? []) {
      (cb as (...a: unknown[]) => void)(...args);
    }
  }
  destroy() {
    this.destroyed = true;
  }
  setKeepAlive(ms: number) {
    this.keepAlive = ms;
  }
  receive(text: string) {
    this.emit('data', Buffer.from(text));
  }
}

class FakeSwarm implements SwarmPort {
  keyPair = { publicKey: Buffer.alloc(32, 1) };
  joined: Buffer[] = [];
  left: Buffer[] = [];
  destroyedCount = 0;
  connections = 0;
  connectionCb: ((c: ConnPort) => void) | undefined;
  on(event: string, cb: (...a: never[]) => void) {
    if (event === 'connection') this.connectionCb = cb as never;
  }
  join(topic: Buffer) {
    this.joined.push(topic);
  }
  leave(topic: Buffer) {
    this.left.push(topic);
  }
  destroy() {
    this.destroyedCount++;
  }
  /** Each connection gets its own handshake hash, as Noise gives. */
  connect(id: number) {
    this.connections++;
    const conn = new FakeConn({
      remotePublicKey: Buffer.alloc(32, id),
      handshakeHash: Buffer.alloc(32, 100 + this.connections),
    });
    this.connectionCb?.(conn);
    return conn;
  }
}

type Counts = Record<string, number>;
const parse = (raw: unknown): Counts | undefined =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Counts)
    : undefined;
interface LineOptions {
  version?: number;
}
function line(value: unknown, options: LineOptions = {}) {
  return `${JSON.stringify({ v: options.version ?? 2, value })}\n`;
}
function proofLine(proof: string) {
  return `${JSON.stringify({ v: 2, proof })}\n`;
}
const OUR_KEY = Buffer.alloc(32, 1);

interface RoomProofOptions {
  conn: FakeConn;
  code: string;
}

/** The proof a device holding `code` sends on `conn`. */
function proofFrom(options: RoomProofOptions) {
  return roomProof({
    code: options.code,
    handshakeHash: options.conn.handshakeHash,
    publicKey: options.conn.remotePublicKey,
  });
}
/** The proof this device sends on `conn` for room `code`. */
function ourLine(options: RoomProofOptions) {
  return proofLine(
    roomProof({
      code: options.code,
      handshakeHash: options.conn.handshakeHash,
      publicKey: OUR_KEY,
    }),
  );
}

interface EnterOptions {
  conn: FakeConn;
  code?: string;
}
/** A peer shows `code` on `conn`; from then on its values count. */
function enter(options: EnterOptions) {
  const code = options.code ?? sync.invite();
  options.conn.receive(proofLine(proofFrom({ conn: options.conn, code })));
  return options.conn;
}

let swarm: FakeSwarm;
let sync: Sync<Counts>;
let logs: string[];

beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((m: string) => void logs.push(m));
  vi.spyOn(console, 'warn').mockImplementation(
    (m: string) => void logs.push(m),
  );
  swarm = new FakeSwarm();
  const [error, made] = createSyncWith<Counts>(
    { parse },
    { createSwarm: () => swarm },
  );
  expect(error).toBeNull();
  sync = made!;
});
afterEach(async () => {
  await sync.close();
  vi.restoreAllMocks();
});

const peerId = (id: number) => Buffer.alloc(32, id).toString('hex');

describe('sync engine', () => {
  it('joins the room topic on start', () => {
    expect(swarm.joined).toHaveLength(1);
    expect(swarm.joined[0]!.equals(topicForInvite(sync.invite()))).toBe(true);
  });

  it('sends our room proof on connect, then the self value once the peer proves the room', () => {
    sync.publish({ tea: 1 });
    const conn = swarm.connect(2);
    const onConnect = conn.written.slice();
    enter({ conn });
    expect({ onConnect, afterProof: conn.written }).toEqual({
      onConnect: [ourLine({ conn, code: sync.invite() })],
      afterProof: [ourLine({ conn, code: sync.invite() }), line({ tea: 1 })],
    });
  });

  it('sends nothing but the proof on connect before a value is published', () => {
    const conn = swarm.connect(2);
    enter({ conn });
    expect(conn.written).toEqual([ourLine({ conn, code: sync.invite() })]);
  });

  it('publish writes to every proven connection', () => {
    const a = enter({ conn: swarm.connect(2) });
    const b = enter({ conn: swarm.connect(3) });
    sync.publish({ tea: 2 });
    expect({ a: a.written, b: b.written }).toEqual({
      a: [ourLine({ conn: a, code: sync.invite() }), line({ tea: 2 })],
      b: [ourLine({ conn: b, code: sync.invite() }), line({ tea: 2 })],
    });
  });

  it('publish does not write to a peer that has not proven the room', () => {
    const conn = swarm.connect(2);
    sync.publish({ tea: 2 });
    expect(conn.written).toEqual([ourLine({ conn, code: sync.invite() })]);
    expect(sync.connected()).toBe(0);
  });

  it('lists self first, then peers by id', () => {
    sync.publish({ me: 1 });
    enter({ conn: swarm.connect(9) }).receive(line({ n: 9 }));
    enter({ conn: swarm.connect(3) }).receive(line({ n: 3 }));
    const values = sync.values();
    expect(values.map((v) => v.self)).toEqual([true, false, false]);
    expect(values.map((v) => v.peer)).toEqual([
      peerId(1),
      peerId(3),
      peerId(9),
    ]);
  });

  it('fires onChange once for the same line twice', () => {
    const listener = vi.fn();
    sync.onChange(listener);
    const conn = enter({ conn: swarm.connect(2) });
    listener.mockClear();
    expect(conn.keepAlive).toBe(2000);
    conn.receive(line({ a: 1 }));
    conn.receive(line({ a: 1 }));
    expect(listener).toHaveBeenCalledTimes(1);
    conn.receive(line({ a: 2 }));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('reads a line split across chunks', () => {
    const conn = enter({ conn: swarm.connect(2) });
    const text = line({ a: 1 });
    conn.receive(text.slice(0, 5));
    conn.receive(text.slice(5));
    expect(sync.values()[0]?.value).toEqual({ a: 1 });
  });

  it('ignores wrong version, bad JSON and rejected values, one log each', () => {
    const conn = enter({ conn: swarm.connect(2) });
    conn.receive(line({ a: 1 }, { version: 1 }));
    conn.receive(line({ a: 1 }, { version: 3 }));
    conn.receive('not json\nalso not\n');
    conn.receive(line(5));
    conn.receive(line('x'));
    expect(sync.values()).toEqual([]);
    expect(logs.filter((l) => l.includes('uses sync v1'))).toHaveLength(1);
    expect(logs.filter((l) => l.includes('uses sync v3'))).toHaveLength(0);
    expect(logs.filter((l) => l.includes('bad message'))).toHaveLength(1);
    expect(
      logs.filter((l) => l.includes('value this app does not accept')),
    ).toHaveLength(1);
  });

  it('drops a value when parse throws', () => {
    const swarm2 = new FakeSwarm();
    const [, s2] = createSyncWith<Counts>(
      {
        parse: () => {
          throw new Error('boom');
        },
      },
      { createSwarm: () => swarm2 },
    );
    if (s2 === null) throw new Error('expected a sync');
    enter({ conn: swarm2.connect(2), code: s2.invite() }).receive(
      line({ a: 1 }),
    );
    expect(s2.values()).toEqual([]);
  });

  it('disconnects a peer that sends an oversized line', () => {
    const conn = swarm.connect(2);
    conn.receive('a'.repeat(33 * 1024));
    expect(conn.destroyed).toBe(true);
    expect(
      logs.some((l) => l.includes('oversized message; disconnected')),
    ).toBe(true);
  });

  it('keeps a disconnected peer value and lowers connected()', () => {
    const conn = enter({ conn: swarm.connect(2) });
    conn.receive(line({ a: 1 }));
    expect(sync.connected()).toBe(1);
    conn.emit('close');
    expect(sync.connected()).toBe(0);
    expect(sync.values()).toHaveLength(1);
  });

  it('keeps a peer connected when a newer connection opens before the old one closes', () => {
    const old = enter({ conn: swarm.connect(2) });
    old.receive(line({ a: 1 }));
    const fresh = enter({ conn: swarm.connect(2) });
    expect(sync.connected()).toBe(1);
    old.emit('close');
    expect(sync.connected()).toBe(1);
    fresh.emit('close');
    expect(sync.connected()).toBe(0);
  });

  it('destroys a connection from itself', () => {
    const conn = swarm.connect(1);
    expect(conn.destroyed).toBe(true);
    expect(sync.connected()).toBe(0);
  });

  it('join clears peers, leaves the old topic and joins the new one', () => {
    const listener = vi.fn();
    const oldCode = sync.invite();
    const conn = enter({ conn: swarm.connect(2) });
    conn.receive(line({ a: 1 }));
    sync.onChange(listener);
    const code = 'ab'.repeat(16);
    expect(sync.join(`  ${code.toUpperCase()} `)).toEqual([null, true]);
    expect(sync.invite()).toBe(code);
    expect(sync.values()).toEqual([]);
    expect(sync.connected()).toBe(0);
    expect(conn.destroyed).toBe(true);
    expect(swarm.left[0]!.equals(topicForInvite(oldCode))).toBe(true);
    expect(swarm.joined[1]!.equals(topicForInvite(code))).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    conn.receive(line({ a: 2 }));
    conn.emit('close');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps at most 16 devices when many connect and disconnect', () => {
    for (let id = 2; id <= 100; id++) {
      const conn = enter({ conn: swarm.connect(id) });
      conn.receive(line({ n: id }));
      conn.emit('close');
    }
    expect(sync.values().length).toBeLessThanOrEqual(16);
    expect(sync.values().at(-1)?.value).toEqual({ n: 100 });
  });

  it('prunes to 16 devices when a new device connects over disconnected ones', () => {
    for (let id = 2; id <= 17; id++) {
      const conn = enter({ conn: swarm.connect(id) });
      conn.receive(line({ n: id }));
      conn.emit('close');
    }
    const conn = enter({ conn: swarm.connect(99) });
    conn.receive(line({ n: 99 }));
    expect(sync.values().length).toBeLessThanOrEqual(16);
    expect(sync.values().map((v) => v.value)).toContainEqual({ n: 99 });
  });

  it('does not show old-room values after join and reconnect', () => {
    enter({ conn: swarm.connect(2) }).receive(line({ n: 2 }));
    sync.join('ab'.repeat(16));
    expect(sync.values()).toEqual([]);
    swarm.connect(3);
    expect(sync.values()).toEqual([]);
  });

  it('join of the current code is a no-op', () => {
    const listener = vi.fn();
    sync.onChange(listener);
    expect(sync.join(sync.invite())).toEqual([null, true]);
    expect(swarm.joined).toHaveLength(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it('join rejects a bad code', () => {
    expect(sync.join('nope')[0]?.code).toBe('sync/bad-invite');
  });

  it('publish rejects non-JSON values', () => {
    expect(sync.publish(5n as never)[0]?.code).toBe('sync/not-json');
  });

  it('calls after close return sync/closed and values stay', async () => {
    sync.publish({ a: 1 });
    await sync.close();
    await sync.close();
    expect(swarm.destroyedCount).toBe(1);
    expect(sync.join('ab'.repeat(16))[0]?.code).toBe('sync/closed');
    expect(sync.publish({ a: 2 })[0]?.code).toBe('sync/closed');
    expect(sync.values()).toHaveLength(1);
  });

  it('logs a throwing listener and keeps notifying the rest', () => {
    const good = vi.fn();
    sync.onChange(() => {
      throw new Error('bad listener');
    });
    sync.onChange(good);
    enter({ conn: swarm.connect(2) });
    expect(
      logs.some((l) => l.includes('onChange listener failed: bad listener')),
    ).toBe(true);
    expect(good).toHaveBeenCalled();
  });

  it('unsubscribe stops notifications', () => {
    const listener = vi.fn();
    const off = sync.onChange(listener);
    off();
    enter({ conn: swarm.connect(2) });
    expect(listener).not.toHaveBeenCalled();
  });

  it('logs only a short room prefix and peer id', () => {
    enter({ conn: swarm.connect(2) });
    expect(logs.some((l) => l.includes(sync.invite()))).toBe(false);
    expect(
      logs.some((l) =>
        l.includes(`peer ${peerId(2).slice(0, 8)} connected (1 connected)`),
      ),
    ).toBe(true);
  });
});

describe('sync engine room proof', () => {
  const OTHER_CODE = 'cd'.repeat(16);

  it('refuses a peer whose proof is for another code: no count, no value, disconnected', () => {
    const conn = swarm.connect(2);
    conn.receive(proofLine(proofFrom({ conn, code: OTHER_CODE })));
    const before = { destroyed: conn.destroyed, connected: sync.connected() };
    sync.publish({ tea: 1 });
    expect({
      ...before,
      written: conn.written,
      logged: logs.some((l) => l.includes("did not prove this room's code")),
    }).toEqual({
      destroyed: true,
      connected: 0,
      written: [ourLine({ conn, code: sync.invite() })],
      logged: true,
    });
  });

  it('refuses a proof made with another device key', () => {
    const conn = swarm.connect(2);
    conn.receive(
      proofLine(
        roomProof({
          code: sync.invite(),
          handshakeHash: conn.handshakeHash,
          publicKey: Buffer.alloc(32, 9),
        }),
      ),
    );
    expect(conn.destroyed).toBe(true);
    expect(sync.connected()).toBe(0);
  });

  it('refuses a proof copied from another connection', () => {
    const first = swarm.connect(2);
    const second = swarm.connect(2);
    second.receive(proofLine(proofFrom({ conn: first, code: sync.invite() })));
    expect({
      second: second.destroyed,
      first: first.destroyed,
      connected: sync.connected(),
    }).toEqual({ second: true, first: false, connected: 0 });
  });

  it('refuses a key-only peer that sends a value without a proof', () => {
    const conn = swarm.connect(2);
    conn.receive(line({ a: 1 }));
    expect(conn.destroyed).toBe(true);
    expect(sync.values()).toEqual([]);
    expect(sync.connected()).toBe(0);
  });

  it('counts and sends to a peer that proves the room', () => {
    const conn = swarm.connect(2);
    expect(sync.connected()).toBe(0);
    enter({ conn });
    expect(conn.destroyed).toBe(false);
    expect(sync.connected()).toBe(1);
  });

  it('refuses a peer that proved the old room after join, and admits one for the new room', () => {
    const oldCode = sync.invite();
    const newCode = 'ab'.repeat(16);
    sync.join(newCode);
    const stale = swarm.connect(2);
    stale.receive(proofLine(proofFrom({ conn: stale, code: oldCode })));
    const staleDestroyed = stale.destroyed;
    const fresh = enter({ conn: swarm.connect(3), code: newCode });
    expect({
      staleDestroyed,
      freshDestroyed: fresh.destroyed,
      connected: sync.connected(),
    }).toEqual({ staleDestroyed: true, freshDestroyed: false, connected: 1 });
  });
});

describe('sync engine liveness', () => {
  beforeEach(async () => {
    await sync.close();
    vi.useFakeTimers();
    swarm = new FakeSwarm();
    const [error, created] = createSyncWith<Counts>(
      { parse },
      { createSwarm: () => swarm },
    );
    if (error !== null) throw new Error(error.message);
    sync = created;
  });
  afterEach(() => vi.useRealTimers());

  it('keeps counting a device whose keep-alives arrive', async () => {
    const changes = { n: 0 };
    sync.onChange(() => {
      changes.n++;
    });
    const conn = enter({ conn: swarm.connect(2) });
    changes.n = 0;
    for (let second = 0; second < 60; second++) {
      if (second % 2 === 1) conn.rawBytesRead += 20;
      await vi.advanceTimersByTimeAsync(1000);
      expect(sync.connected()).toBe(1);
    }
    expect(changes.n).toBe(0);
    await sync.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops counting a silent device but keeps its connection', async () => {
    const changes = { n: 0 };
    const conn = enter({ conn: swarm.connect(2) });
    conn.rawBytesRead += 20;
    conn.receive(line({ tea: 1 }));
    sync.onChange(() => {
      changes.n++;
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(sync.connected()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect({
      connected: sync.connected(),
      changes: changes.n,
      destroyed: conn.destroyed,
    }).toEqual({ connected: 0, changes: 1, destroyed: false });
  });

  it('counts a silent device again the moment a line arrives', async () => {
    const conn = enter({ conn: swarm.connect(2) });
    conn.receive(line({ tea: 1 }));
    await vi.advanceTimersByTimeAsync(6000);
    expect(sync.connected()).toBe(0);
    const changes = { n: 0 };
    sync.onChange(() => {
      changes.n++;
    });
    conn.receive(line({ tea: 1 }));
    expect(sync.connected()).toBe(1);
    expect(changes.n).toBe(1);
  });

  it('does not drop devices after this device was suspended', async () => {
    const changes = { n: 0 };
    enter({ conn: swarm.connect(2) });
    sync.onChange(() => {
      changes.n++;
    });
    await vi.advanceTimersByTimeAsync(5000);
    vi.setSystemTime(Date.now() + 2001);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.connected()).toBe(1);
    expect(changes.n).toBe(0);
    await vi.advanceTimersByTimeAsync(4000);
    vi.setSystemTime(Date.now() + 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.connected()).toBe(0);
  });

  it('does not treat a check 1.5 s late as a suspend', async () => {
    const conn = enter({ conn: swarm.connect(2) });
    conn.receive(line({ tea: 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    vi.setSystemTime(Date.now() + 1500);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.connected()).toBe(0);
  });

  it('keeps dropping a silent device when every check runs 1.5 s late', async () => {
    const conn = enter({ conn: swarm.connect(2) });
    conn.receive(line({ tea: 1 }));
    for (let check = 0; check < 8; check++) {
      await vi.advanceTimersByTimeAsync(1000);
      vi.setSystemTime(Date.now() + 1500);
    }
    expect(sync.connected()).toBe(0);
  });

  it('does not treat a check exactly 2 s late as a suspend', async () => {
    const conn = enter({ conn: swarm.connect(2) });
    conn.receive(line({ tea: 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    vi.setSystemTime(Date.now() + 2000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.connected()).toBe(0);
  });

  it('keeps silence running when two checks read the same time', async () => {
    const conn = enter({ conn: swarm.connect(2) });
    conn.receive(line({ tea: 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    vi.setSystemTime(Date.now() - 1000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sync.connected()).toBe(0);
  });

  it('stops counting a silent device after the wall clock steps back', async () => {
    const conn = enter({ conn: swarm.connect(2) });
    conn.receive(line({ tea: 1 }));
    await vi.advanceTimersByTimeAsync(1000);
    vi.setSystemTime(Date.now() - 60_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sync.connected()).toBe(0);
  });
});

describe('sync engine saved value', () => {
  const dir = '/fake/storage';
  function valuesFile() {
    return path.join(dir, 'ekrooh-sync-values.json');
  }
  function stored() {
    return files.texts.get(valuesFile()) ?? '';
  }
  let files: FakeSyncFiles;
  beforeEach(() => {
    files = createFakeSyncFiles();
  });
  function start(storage: string = dir) {
    const s = new FakeSwarm();
    const [error, made] = createSyncWith<Counts>(
      { parse, storage },
      { createSwarm: () => s, files },
    );
    expect(error).toBeNull();
    if (made === null) throw new Error('expected a sync');
    return { swarm: s, sync: made };
  }

  it('restores the last published value on the first values()', async () => {
    const a = start();
    a.sync.publish({ tea: 2 });
    await a.sync.close();
    const b = start();
    expect(b.sync.values()).toEqual([
      {
        peer: Buffer.alloc(32, 1).toString('hex'),
        self: true,
        value: { tea: 2 },
      },
    ]);
    expect(b.sync.connected()).toBe(0);
  });

  it('keeps the newest of several published values', async () => {
    const a = start();
    a.sync.publish({ tea: 1 });
    a.sync.publish({ tea: 2 });
    await a.sync.close();
    expect(start().sync.values()[0]?.value).toEqual({ tea: 2 });
  });

  it('sends a restored value to a peer that proves the room', async () => {
    const a = start();
    a.sync.publish({ tea: 2 });
    await a.sync.close();
    const b = start();
    const conn = b.swarm.connect(2);
    enter({ conn, code: b.sync.invite() });
    expect(conn.written).toEqual([
      ourLine({ conn, code: b.sync.invite() }),
      line({ tea: 2 }),
    ]);
  });

  it('does not save other devices', async () => {
    const a = start();
    enter({ conn: a.swarm.connect(2), code: a.sync.invite() }).receive(
      line({ coffee: 1 }),
    );
    await a.sync.close();
    expect(files.texts.has(valuesFile())).toBe(false);
    expect(start().sync.values()).toEqual([]);
  });

  it('starts empty and warns on a corrupt file', () => {
    files.texts.set(valuesFile(), '{nope');
    const a = start();
    expect(a.sync.values()).toEqual([]);
    expect(logs.some((l) => l.includes('is unreadable'))).toBe(true);
    expect(a.sync.publish({ tea: 1 })[0]).toBeNull();
    expect(JSON.parse(stored())).toEqual({
      version: 1,
      self: { tea: 1 },
    });
  });

  it.each([
    ['a newer version', { version: 2, self: { tea: 1 } }],
    ['a value parse rejects', { version: 1, self: 'x' }],
    ['no value', { version: 1 }],
    ['a non-object', 5],
  ])('starts empty for %s', (_name, content) => {
    files.texts.set(valuesFile(), JSON.stringify(content));
    expect(start().sync.values()).toEqual([]);
    expect(logs.some((l) => l.includes('is unreadable'))).toBe(true);
  });

  it('starts empty without a warning when nothing was saved', () => {
    expect(start().sync.values()).toEqual([]);
    expect(logs.some((l) => l.includes('[sync] could not read'))).toBe(false);
  });

  it('refuses the vote and changes nothing when the save fails', () => {
    const a = start();
    a.sync.publish({ tea: 1 });
    const code = a.sync.invite();
    const conn = enter({ conn: a.swarm.connect(2), code });
    const before = conn.written.length;
    files.failWrites = true;
    const [error] = a.sync.publish({ tea: 2 });
    expect(error?.code).toBe('sync/save-failed');
    expect(a.sync.values()[0]?.value).toEqual({ tea: 1 });
    expect(conn.written).toHaveLength(before);
    const late = enter({ conn: a.swarm.connect(3), code });
    expect(late.written).toEqual([
      ourLine({ conn: late, code }),
      line({ tea: 1 }),
    ]);
  });

  it('does not touch the disk without storage', () => {
    const a = start('');
    expect(a.sync.publish({ tea: 1 })[0]).toBeNull();
    expect({ writes: files.writes, texts: [...files.texts] }).toEqual({
      writes: [],
      texts: [],
    });
  });

  it('drops a restored value it cannot send', () => {
    files.texts.set(
      valuesFile(),
      JSON.stringify({ version: 1, self: { tea: 1 } }),
    );
    const s = new FakeSwarm();
    const [error, made] = createSyncWith<Counts>(
      { parse: () => ({ tea: 1n }) as never, storage: dir },
      { createSwarm: () => s, files },
    );
    expect(error).toBeNull();
    if (made === null) throw new Error('expected a sync');
    expect(made.values()).toEqual([]);
    const conn = enter({ conn: s.connect(2), code: made.invite() });
    expect(conn.written).toEqual([ourLine({ conn, code: made.invite() })]);
  });

  it('does not save a value that cannot be encoded', () => {
    const a = start();
    const [error] = a.sync.publish({ tea: 1n as never });
    expect(error).not.toBeNull();
    expect(files.texts.has(valuesFile())).toBe(false);
  });
});
