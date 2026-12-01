import { err, ok } from '../messages/errors';
import type { CoreError, Either } from '../messages/types';
import { parseInviteCode, topicForInvite } from './invite';
import { loadSyncState, saveSyncState } from './sync-state-file';
import { loadSelfValue, saveSelfValue } from './sync-values-file';
import { MAX_LINE_BYTES, createLineReader, encodeSyncLine } from './wire';

export type SyncOptions<T> = {
  /** Existing directory for this device's sync identity, current room and
   * last published value. Pass `runtime.config.storage`. Without it (or if it
   * is missing/unwritable) identity and room live in memory and a restart
   * starts a new room. */
  storage?: string;
  /** Validates a peer's value. Return the typed value, or undefined to drop
   * it. Required. */
  parse: (raw: unknown) => T | undefined;
};

export type SyncValue<T> = { peer: string; self: boolean; value: T };

export interface Sync<T> {
  /** This device's current room code: 32 lowercase hex chars. */
  invite(): string;
  /** Leave the current room and join the one named by `code`. */
  join(code: string): Either<CoreError, true>;
  /** Replace this device's value, save it when `storage` is set, and send it
   * to every connected device. Returns `sync/save-failed` and changes nothing
   * when the save fails. */
  publish(value: T): Either<CoreError, true>;
  /** Latest value of every device seen in this room: self first, then by peer
   * id. This device's own value is kept across restarts when `storage` is set. */
  values(): SyncValue<T>[];
  /** Devices heard from in the last 6 s (not counting this one). A device that
   * is closed, crashed or offline drops out within about 7 s and counts again
   * as soon as anything arrives from it. */
  connected(): number;
  /** Called after a peer value changes, a device connects, disconnects, goes
   * silent or is heard again, or join() succeeds. Returns unsubscribe. */
  onChange(listener: () => void): () => void;
  close(): Promise<void>;
}

/** The slice of a Hyperswarm connection the engine uses. */
export interface ConnPort {
  remotePublicKey: Uint8Array;
  write(data: string): unknown;
  on(event: 'data', cb: (chunk: Uint8Array) => void): unknown;
  on(event: 'error', cb: (error: unknown) => void): unknown;
  on(event: 'close', cb: () => void): unknown;
  destroy(): unknown;
  /** Bytes received so far, keep-alives included. */
  rawBytesRead: number;
  setKeepAlive(ms: number): unknown;
}

/** The slice of a Hyperswarm the engine uses; tests supply a fake. */
export interface SwarmPort {
  keyPair: { publicKey: Uint8Array };
  on(event: 'connection', cb: (conn: ConnPort) => void): unknown;
  on(event: 'error', cb: (error: unknown) => void): unknown;
  join(topic: Buffer, opts: { server: boolean; client: boolean }): unknown;
  leave(topic: Buffer): unknown;
  destroy(): unknown;
}

type Peer<T> = {
  conns: Set<ConnPort>;
  raw: string | undefined;
  value: T | undefined;
  warned: Set<string>;
  counted: boolean;
};

/** Most devices a room remembers; matches the swarm's maxPeers. */
const MAX_PEERS = 16;
/** Idle connections send Hyperswarm's empty keep-alive this often. */
const KEEP_ALIVE_MS = 2000;
/** A device with nothing received for this long is not counted by connected(). */
const SILENT_MS = 6000;
/** How often silence is checked. */
const CHECK_MS = 1000;

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

export function createSyncWith<T>(
  options: SyncOptions<T>,
  deps: { createSwarm(seed: Buffer): SwarmPort },
): Either<CoreError, Sync<T>> {
  const [stateError, state] = loadSyncState(options.storage);
  if (stateError !== null) return [stateError, null];

  const swarm = deps.createSwarm(Buffer.from(state.seed, 'hex'));
  const selfId = hex(swarm.keyPair.publicKey);
  const peers = new Map<string, Peer<T>>();
  const listeners = new Set<() => void>();
  let room = state.room;
  let topic = topicForInvite(room);
  let selfLine: string | undefined;
  let selfValue: T | undefined = loadSelfValue(options.storage, options.parse);
  if (selfValue !== undefined) {
    const [encodeError, line] = encodeSyncLine(selfValue);
    if (encodeError === null) {
      selfLine = line;
    } else {
      selfValue = undefined;
    }
  }
  let closed = false;
  const heard = new Map<ConnPort, { bytes: number; at: number }>();
  let lastCheck = Date.now();

  const fire = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[sync] onChange listener failed: ${message}`);
      }
    }
  };

  const connected = () => {
    let count = 0;
    for (const peer of peers.values()) if (peer.counted) count++;
    return count;
  };

  const hear = (conn: ConnPort, now: number) => {
    heard.set(conn, { bytes: conn.rawBytesRead, at: now });
  };

  /** Returns whether the peer's counted state changed. */
  const recount = (peer: Peer<T>, now: number): boolean => {
    const before = peer.counted;
    peer.counted = [...peer.conns].some(
      (c) => now - (heard.get(c)?.at ?? -Infinity) < SILENT_MS,
    );
    return peer.counted !== before;
  };

  const peerFor = (id: string): Peer<T> => {
    const existing = peers.get(id);
    if (existing !== undefined) return existing;
    const created: Peer<T> = {
      conns: new Set(),
      raw: undefined,
      value: undefined,
      warned: new Set(),
      counted: false,
    };
    peers.set(id, created);
    return created;
  };

  const prune = () => {
    for (const [id, peer] of peers) {
      if (peers.size <= MAX_PEERS) return;
      if (peer.conns.size === 0) peers.delete(id);
    }
  };

  const warnOnce = (peer: Peer<T>, key: string, message: string) => {
    if (peer.warned.has(key)) return;
    peer.warned.add(key);
    console.warn(message);
  };

  const joinTopic = () => {
    swarm.join(topic, { server: true, client: true });
    console.log(`[sync] in room ${room.slice(0, 4)}…`);
  };

  swarm.on('error', () => {});

  swarm.on('connection', (conn) => {
    conn.on('error', () => {});
    const id = hex(conn.remotePublicKey);
    if (closed || id === selfId) {
      conn.destroy();
      return;
    }
    const short = id.slice(0, 8);
    const peer = peerFor(id);
    peer.conns.add(conn);
    conn.setKeepAlive(KEEP_ALIVE_MS);
    hear(conn, Date.now());
    recount(peer, Date.now());
    console.log(`[sync] peer ${short} connected (${connected()} connected)`);
    if (selfLine !== undefined) conn.write(selfLine);

    const reader = createLineReader({
      maxBytes: MAX_LINE_BYTES,
      onOverflow: () => {
        console.warn(
          `[sync] peer ${short} sent an oversized message; disconnected`,
        );
        conn.destroy();
      },
      onLine: (line) => {
        if (!peer.conns.has(conn)) return;
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          warnOnce(peer, 'json', `[sync] peer ${short} sent a bad message`);
          return;
        }
        const record =
          typeof message === 'object' && message !== null
            ? (message as Record<string, unknown>)
            : {};
        if (record.v !== 1) {
          warnOnce(
            peer,
            'version',
            `[sync] peer ${short} uses sync v${String(record.v)}; update @ekrooh/bare on both devices`,
          );
          return;
        }
        let parsed: T | undefined;
        try {
          parsed = options.parse(record.value);
        } catch {
          parsed = undefined;
        }
        if (parsed === undefined) {
          warnOnce(
            peer,
            'parse',
            `[sync] peer ${short} sent a value this app does not accept`,
          );
          return;
        }
        if (peer.raw === line) return;
        peer.raw = line;
        peer.value = parsed;
        fire();
      },
    });
    conn.on('data', (chunk) => {
      if (peer.conns.has(conn)) {
        hear(conn, Date.now());
        if (recount(peer, Date.now())) fire();
      }
      reader.push(chunk);
    });
    conn.on('close', () => {
      heard.delete(conn);
      if (!peer.conns.delete(conn)) return;
      recount(peer, Date.now());
      console.log(
        `[sync] peer ${short} disconnected (${connected()} connected)`,
      );
      prune();
      fire();
    });
    fire();
  });

  joinTopic();

  const timer = setInterval(() => {
    const now = Date.now();
    const late = now - lastCheck > 2 * CHECK_MS;
    lastCheck = now;
    for (const [conn, seen] of heard) {
      if (late || conn.rawBytesRead !== seen.bytes) hear(conn, now);
    }
    let changed = false;
    for (const peer of peers.values()) {
      if (recount(peer, now)) changed = true;
    }
    if (changed) fire();
  }, CHECK_MS);

  const sync: Sync<T> = {
    invite: () => room,
    join(code) {
      if (closed) return err('sync/closed', 'This sync was closed.');
      const [error, next] = parseInviteCode(code);
      if (error !== null) return [error, null];
      if (next === room) return ok(true);
      void Promise.resolve(swarm.leave(topic)).catch(() => {});
      const old = [...peers.values()].flatMap((p) => [...p.conns]);
      for (const peer of peers.values()) peer.conns.clear();
      peers.clear();
      heard.clear();
      for (const conn of old) conn.destroy();
      room = next;
      topic = topicForInvite(room);
      saveSyncState(options.storage, { ...state, room });
      joinTopic();
      fire();
      return ok(true);
    },
    publish(value) {
      if (closed) return err('sync/closed', 'This sync was closed.');
      const [error, line] = encodeSyncLine(value);
      if (error !== null) return [error, null];
      const [saveError] = saveSelfValue(options.storage, value);
      if (saveError !== null) return [saveError, null];
      selfLine = line;
      selfValue = value;
      for (const peer of peers.values()) {
        for (const conn of peer.conns) conn.write(line);
      }
      return ok(true);
    },
    values() {
      const out: SyncValue<T>[] = [];
      if (selfValue !== undefined) {
        out.push({ peer: selfId, self: true, value: selfValue });
      }
      const ids = [...peers.keys()].sort();
      for (const id of ids) {
        const value = peers.get(id)?.value;
        if (value !== undefined) out.push({ peer: id, self: false, value });
      }
      return out;
    },
    connected,
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      listeners.clear();
      await Promise.resolve(swarm.destroy()).catch(() => {});
    },
  };
  return ok(sync);
}
