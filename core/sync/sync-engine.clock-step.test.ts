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
import { roomProof } from './invite';

type Handler = (...args: never[]) => void;

class FakeConn implements ConnPort {
  remotePublicKey: Uint8Array;
  handshakeHash: Uint8Array;
  written: string[] = [];
  destroyed = false;
  rawBytesRead = 0;
  keepAlive = 0;
  handlers = new Map<string, Handler[]>();
  constructor(options: {
    remotePublicKey: Uint8Array;
    handshakeHash: Uint8Array;
  }) {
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
function line(value: unknown) {
  return `${JSON.stringify({ v: 2, value })}\n`;
}
function proofLine(proof: string) {
  return `${JSON.stringify({ v: 2, proof })}\n`;
}

/** A peer shows the room code on `conn`; from then on its values count. */
function enter(conn: FakeConn) {
  const proof = roomProof({
    code: sync.invite(),
    handshakeHash: conn.handshakeHash,
    publicKey: conn.remotePublicKey,
  });
  conn.receive(proofLine(proof));
  return conn;
}

let swarm: FakeSwarm;
let sync: Sync<Counts>;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.useFakeTimers();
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('sync engine wall clock step back', () => {
  it('drops a silent device after a 500 ms step back', async () => {
    const conn = enter(swarm.connect(2));
    conn.receive(line({ tea: 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    vi.setSystemTime(Date.now() - 500);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.connected()).toBe(0);
  });
});

describe('sync engine value heard after a step back', () => {
  it('keeps a value heard before the next check counted from its hear', async () => {
    const conn = enter(swarm.connect(2));
    await vi.advanceTimersByTimeAsync(4000);
    vi.setSystemTime(Date.now() - 500);
    await vi.advanceTimersByTimeAsync(500);
    conn.receive(line({ tea: 1 }));
    await vi.advanceTimersByTimeAsync(5500);
    expect(sync.connected()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.connected()).toBe(0);
  });

  it('keeps a value heard after a step back larger than the time since the check', async () => {
    const conn = enter(swarm.connect(2));
    await vi.advanceTimersByTimeAsync(4000);
    await vi.advanceTimersByTimeAsync(200);
    vi.setSystemTime(Date.now() - 500);
    await vi.advanceTimersByTimeAsync(100);
    conn.receive(line({ tea: 1 }));
    await vi.advanceTimersByTimeAsync(5700);
    expect(sync.connected()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sync.connected()).toBe(0);
  });
});
