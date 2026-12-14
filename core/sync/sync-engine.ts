import { err, ok } from '../messages/errors';
import type { CoreError, Either } from '../messages/types';
import { parseInviteCode, roomProof, topicForInvite } from './invite';
import { loadSyncState, saveSyncState } from './sync-state-file';
import { type SyncFiles, unsafeSyncFiles } from './sync-files';
import { loadSelfValue, saveSelfValue } from './sync-values-file';
import {
  createLineReader,
  encodeProofLine,
  encodeSyncLine,
  MAX_LINE_BYTES,
} from './wire';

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
  /** Noise handshake hash: the same on both ends, different per connection. */
  handshakeHash: Uint8Array;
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

/** One connection to a peer. Until the peer's room proof checks out, the
 * connection is neither counted nor sent a value. */
// `heard` marks a stamp taken since the last check, so a step back cannot hide it.
type Link = { bytes: number; at: number; proven: boolean; heard: boolean };

type Peer<T> = {
  conns: Map<ConnPort, Link>;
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
/** A check that runs this much later than CHECK_MS means the device was suspended. */
const LATE_MS = 2000;

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

export interface SyncDeps {
  createSwarm(seed: Buffer): SwarmPort;
  files?: SyncFiles;
}

export function createSyncWith<T>(
  options: SyncOptions<T>,
  deps: SyncDeps,
): Either<CoreError, Sync<T>> {
  const files = deps.files ?? unsafeSyncFiles;
  const [stateError, state] = loadSyncState(options.storage, { files });
  if (stateError !== null) return [stateError, null];

  const swarm = deps.createSwarm(Buffer.from(state.seed, 'hex'));
  const selfId = hex(swarm.keyPair.publicKey);
  const peers = new Map<string, Peer<T>>();
  const listeners = new Set<() => void>();
  let room = state.room;
  let topic = topicForInvite(room);
  let selfLine: string | undefined;
  let selfValue: T | undefined = loadSelfValue(options.storage, {
    parse: options.parse,
    files,
  });
  if (selfValue !== undefined) {
    const [encodeError, line] = encodeSyncLine(selfValue);
    if (encodeError === null) {
      selfLine = line;
    } else {
      selfValue = undefined;
    }
  }
  let closed = false;
  let lastCheck = Date.now();
  // Added to the wall clock so silence never runs backward after a step back.
  let clockOffset = 0;
  const clock = () => Date.now() + clockOffset;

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

  function connected(): number {
    let count = 0;
    for (const peer of peers.values()) if (peer.counted) count++;
    return count;
  }

  function hear(peer: Peer<T>, conn: ConnPort): void {
    const link = peer.conns.get(conn);
    if (link === undefined) return;
    link.bytes = conn.rawBytesRead;
    link.at = clock();
    link.heard = true;
  }

  /** Returns whether the peer's counted state changed. */
  function recount(peer: Peer<T>): boolean {
    const before = peer.counted;
    const now = clock();
    peer.counted = [...peer.conns.values()].some(
      ({ at, proven }) => proven && now - at < SILENT_MS,
    );
    return peer.counted !== before;
  }

  /** The room proof for one connection, made with the key of the device
   * that sent it. */
  function proofFor(conn: ConnPort, publicKey: Uint8Array): string {
    return roomProof({
      code: room,
      handshakeHash: conn.handshakeHash,
      publicKey,
    });
  }

  function peerFor(id: string): Peer<T> {
    const existing = peers.get(id);
    if (existing !== undefined) return existing;
    const created: Peer<T> = {
      conns: new Map(),
      raw: undefined,
      value: undefined,
      warned: new Set(),
      counted: false,
    };
    peers.set(id, created);
    return created;
  }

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
    conn.setKeepAlive(KEEP_ALIVE_MS);
    peer.conns.set(conn, {
      bytes: conn.rawBytesRead,
      at: clock(),
      proven: false,
      heard: true,
    });
    // Our proof goes first; the value follows once theirs checks out.
    conn.write(encodeProofLine(proofFor(conn, swarm.keyPair.publicKey)));

    const reader = createLineReader({
      maxBytes: MAX_LINE_BYTES,
      onOverflow: () => {
        console.warn(
          `[sync] peer ${short} sent an oversized message; disconnected`,
        );
        conn.destroy();
      },
      onLine: (line) => {
        const link = peer.conns.get(conn);
        if (link === undefined) return;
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
        if (record.v !== 2) {
          warnOnce(
            peer,
            'version',
            `[sync] peer ${short} uses sync v${String(record.v)}; update @ekrooh/bare on both devices`,
          );
          return;
        }
        if (!link.proven) {
          if (record.proof !== proofFor(conn, conn.remotePublicKey)) {
            conn.destroy();
            warnOnce(
              peer,
              'proof',
              `[sync] peer ${short} did not prove this room's code; disconnected`,
            );
            return;
          }
          link.proven = true;
          recount(peer);
          prune();
          if (selfLine !== undefined) conn.write(selfLine);
          console.log(
            `[sync] peer ${short} connected (${connected()} connected)`,
          );
          fire();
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
        hear(peer, conn);
        if (recount(peer)) fire();
      }
      reader.push(chunk);
    });
    conn.on('close', () => {
      if (!peer.conns.delete(conn)) return;
      if (peer.conns.size === 0) {
        // Re-insert so the map runs in disconnect order; prune evicts earliest first.
        peers.delete(id);
        peers.set(id, peer);
      }
      recount(peer);
      console.log(
        `[sync] peer ${short} disconnected (${connected()} connected)`,
      );
      prune();
      fire();
    });
  });

  joinTopic();

  const timer = setInterval(() => {
    const wall = Date.now();
    const gap = wall - lastCheck;
    // A check always runs CHECK_MS after the last, so a shorter gap means the
    // wall clock stepped back by the shortfall: move the clock forward to match.
    const step = Math.max(0, CHECK_MS - gap);
    clockOffset += step;
    // Values heard since the last check were stamped before this step.
    for (const peer of peers.values()) {
      for (const link of peer.conns.values()) {
        if (link.heard) link.at += step;
        link.heard = false;
      }
    }
    // A negative gap means the wall clock stepped back: restart every silence.
    const late = gap < 0 || gap > CHECK_MS + LATE_MS;
    lastCheck = wall;
    let changed = false;
    for (const peer of peers.values()) {
      for (const [conn, { bytes }] of peer.conns) {
        if (late || conn.rawBytesRead !== bytes) hear(peer, conn);
      }
      if (recount(peer)) changed = true;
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
      const old = [...peers.values()].flatMap((p) => [...p.conns.keys()]);
      for (const peer of peers.values()) peer.conns.clear();
      peers.clear();
      for (const conn of old) conn.destroy();
      room = next;
      topic = topicForInvite(room);
      saveSyncState(options.storage, {
        state: { ...state, room },
        files,
      });
      joinTopic();
      fire();
      return ok(true);
    },
    publish(value) {
      if (closed) return err('sync/closed', 'This sync was closed.');
      const [error, line] = encodeSyncLine(value);
      if (error !== null) return [error, null];
      const [saveError] = saveSelfValue(options.storage, {
        value,
        files,
      });
      if (saveError !== null) return [saveError, null];
      selfLine = line;
      selfValue = value;
      for (const peer of peers.values()) {
        for (const [conn, link] of peer.conns) {
          if (link.proven) conn.write(line);
        }
      }
      fire();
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
