import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  type ConnPort,
  createSyncWith,
  type SwarmPort,
  type Sync,
} from './sync-engine';
import { roomProof } from './invite';

type DataHandler = (chunk: Uint8Array) => void;
type VoidHandler = () => void;
type ErrorHandler = (error: unknown) => void;
type ConnListener =
  | ['data', DataHandler]
  | ['close', VoidHandler]
  | ['error', ErrorHandler];
type SwarmListener = [event: string, cb: (conn: ConnPort) => void];

interface FakeConnOptions {
  remotePublicKey: Uint8Array;
  handshakeHash: Uint8Array;
}

class FakeConn implements ConnPort {
  remotePublicKey: Uint8Array;
  handshakeHash: Uint8Array;
  rawBytesRead = 0;
  dataHandlers: DataHandler[] = [];
  closeHandlers: VoidHandler[] = [];
  constructor(options: FakeConnOptions) {
    this.remotePublicKey = options.remotePublicKey;
    this.handshakeHash = options.handshakeHash;
  }
  write(_data: string) {}
  on(...args: ConnListener) {
    switch (args[0]) {
      case 'data':
        this.dataHandlers.push(args[1]);
        break;
      case 'close':
        this.closeHandlers.push(args[1]);
        break;
      default:
        break;
    }
    return this;
  }
  destroy() {}
  setKeepAlive(_ms: number) {}
  receive(text: string) {
    const chunk = Buffer.from(text);
    for (const handler of this.dataHandlers) handler(chunk);
  }
  close() {
    for (const handler of this.closeHandlers) handler();
  }
}

class FakeSwarm implements SwarmPort {
  keyPair = { publicKey: Buffer.alloc(32, 1) };
  connections = 0;
  connectionHandler: ((conn: ConnPort) => void) | undefined;
  on(...args: SwarmListener) {
    if (args[0] === 'connection') this.connectionHandler = args[1];
  }
  join(_topic: Buffer) {}
  leave(_topic: Buffer) {}
  destroy() {}
  connect(id: number) {
    this.connections++;
    const conn = new FakeConn({
      remotePublicKey: Buffer.alloc(32, id),
      handshakeHash: Buffer.alloc(32, 100 + this.connections),
    });
    this.connectionHandler?.(conn);
    return conn;
  }
}

type Counts = Record<string, number>;

function parse(raw: unknown): Counts | undefined {
  const isObject = typeof raw === 'object' && raw !== null;
  if (!isObject || Array.isArray(raw)) {
    return undefined;
  }
  const counts: Counts = {};
  for (const [key, count] of Object.entries(raw)) {
    if (typeof count !== 'number') return undefined;
    counts[key] = count;
  }
  return counts;
}

function line(value: unknown) {
  return `${JSON.stringify({ v: 2, value })}\n`;
}

function proofLine(proof: string) {
  return `${JSON.stringify({ v: 2, proof })}\n`;
}

let swarm: FakeSwarm;
let sync: Sync<Counts>;
const realLog = console.log;
const realWarn = console.warn;

/** A peer shows the room code on `conn` and publishes `value`. */
function enter(conn: FakeConn, value: Counts) {
  const proof = roomProof({
    code: sync.invite(),
    handshakeHash: conn.handshakeHash,
    publicKey: conn.remotePublicKey,
  });
  conn.receive(proofLine(proof));
  conn.receive(line(value));
  return conn;
}

beforeEach(() => {
  console.log = () => undefined;
  console.warn = () => undefined;
  swarm = new FakeSwarm();
  const [error, made] = createSyncWith<Counts>(
    { parse },
    { createSwarm: () => swarm },
  );
  if (error !== null || made === undefined) throw new Error('sync not created');
  sync = made;
});

afterEach(async () => {
  await sync.close();
  console.log = realLog;
  console.warn = realWarn;
});

describe('sync engine kept value eviction order', () => {
  it('drops the device that disconnected earliest, not the one connected earliest', () => {
    const conns = new Map<number, FakeConn>();
    for (let id = 2; id <= 17; id++) {
      conns.set(id, enter(swarm.connect(id), { n: id }));
    }
    closeDevice(conns, { id: 3 });
    closeDevice(conns, { id: 2 });
    enter(swarm.connect(99), { n: 99 });
    const kept = sync.values().map((entry) => entry.value);
    expect(kept).toHaveLength(16);
    expect(kept).toContainEqual({ n: 2 });
    expect(kept).not.toContainEqual({ n: 3 });
  });
});

interface CloseDeviceOptions {
  id: number;
}

function closeDevice(
  conns: Map<number, FakeConn>,
  options: CloseDeviceOptions,
) {
  const conn = conns.get(options.id);
  if (conn === undefined) throw new Error(`no device ${options.id}`);
  conn.close();
}
