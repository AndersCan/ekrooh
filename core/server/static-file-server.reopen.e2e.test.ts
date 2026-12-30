import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createReopenableLoopbackServer } from './static-file-server';
import { sessionNonce } from './loopback-gate';

const TOKEN = 'reopen-token';

/** Every server the loopback creates; the last one is the listening server.
 * Recording it lets a test take its socket the way iOS does. */
let listening: http.Server[] = [];
const realCreateServer = http.createServer.bind(http);
vi.spyOn(http, 'createServer').mockImplementation((...args) => {
  const created = realCreateServer(...args);
  listening.push(created);
  return created;
});

let cleanup: Array<() => Promise<void> | void> = [];
let dir: string;

afterEach(async () => {
  for (const undo of cleanup.reverse()) await undo();
  cleanup = [];
  listening = [];
  fs.rmSync(dir, { recursive: true, force: true });
});

function setup() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reopen-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<html>index</html>');
  const server = createReopenableLoopbackServer({ auth: true, token: TOKEN });
  server.mountDir('/', dir);
  cleanup.push(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  return server;
}

/** Takes the listening socket away, as iOS does to a suspended app. */
function takeListeningSocket(): Promise<void> {
  const lost = listening[listening.length - 1];
  return new Promise((resolve) => lost.close(() => resolve()));
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });
}

function get(url: string, cookie?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      url,
      { agent: false, headers: cookie ? { cookie } : {} },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
  });
}

describe('createReopenableLoopbackServer.reopen', () => {
  it('does nothing while the listening socket still answers', async () => {
    const server = setup();
    const { origin } = await server.credentials();
    const before = listening.length;

    expect(await server.reopen()).toEqual([null, false]);

    expect(listening.length).toBe(before);
    expect(await server.origin()).toBe(origin);
  });

  it('listens again on the same port after the socket was taken', async () => {
    const server = setup();
    const { origin, port } = await server.credentials();
    await takeListeningSocket();

    expect(await server.reopen()).toEqual([null, true]);

    const again = await server.credentials();
    expect(again.port).toBe(port);
    expect(again.origin).toBe(origin);
    expect(
      await get(`${origin}/`, `bare_session_${port}=${sessionNonce(TOKEN)}`),
    ).toBe(200);
  }, 10_000);

  it('keeps the session cookie valid across the reopen', async () => {
    const server = setup();
    const { origin, port } = await server.credentials();
    const cookie = `bare_session_${port}=${sessionNonce(TOKEN)}`;
    expect(await get(`${origin}/`, cookie)).toBe(200);
    expect(await get(`${origin}/`)).not.toBe(200);

    await takeListeningSocket();
    expect(await server.reopen()).toEqual([null, true]);

    expect(await get(`${origin}/`, cookie)).toBe(200);
  }, 10_000);

  it('reports an error when the port stays taken, then retries on the next call', async () => {
    const server = setup();
    const { port } = await server.credentials();
    await takeListeningSocket();
    const blocker = net.createServer();
    const accepted: net.Socket[] = [];
    blocker.on('connection', (socket) => accepted.push(socket));
    await new Promise<void>((resolve) =>
      blocker.listen(port, '127.0.0.1', () => resolve()),
    );

    const [error, listened] = await server.reopen();
    expect(listened).toBeNull();
    expect(error?.message).toMatch(/EADDRINUSE/);

    for (const socket of accepted) socket.destroy();
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    expect(await server.reopen()).toEqual([null, true]);
    expect((await server.credentials()).port).toBe(port);
  }, 15_000);

  it('does nothing after close', async () => {
    const server = setup();
    await server.credentials();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup = [];

    expect(await server.reopen()).toEqual([null, false]);
  });
  it('resolves with the error when the first bind never happened', async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) =>
      blocker.listen(0, '127.0.0.1', () => resolve()),
    );
    const address = blocker.address();
    if (typeof address !== 'object' || address === null) {
      throw new Error('blocker has no address');
    }
    const port = address.port;
    cleanup.push(
      () => new Promise<void>((resolve) => blocker.close(() => resolve())),
    );
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reopen-'));
    const server = createReopenableLoopbackServer({
      auth: true,
      token: TOKEN,
      port,
    });
    cleanup.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    await expect(server.origin()).rejects.toThrow(/EADDRINUSE/);

    const [error, listened] = await server.reopen();
    expect(listened).toBeNull();
    expect(error?.message).toMatch(/EADDRINUSE/);
  });

  it('does nothing before the origin is bound', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reopen-'));
    const server = createReopenableLoopbackServer({ auth: true, token: TOKEN });
    cleanup.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );

    expect(await server.reopen()).toEqual([null, false]);
  });

  it('does not listen again when closed during a reopen', async () => {
    const server = setup();
    const { port } = await server.credentials();
    await takeListeningSocket();
    const blocker = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) =>
      blocker.listen(port, '127.0.0.1', () => resolve()),
    );

    const pending = server.reopen();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    const createdAtClose = listening.length;

    expect(await pending).toEqual([null, false]);
    expect(listening.length).toBe(createdAtClose);
    expect(await canConnect(port)).toBe(false);
  }, 15_000);

  it('resolves without an error when closed while the port stays taken', async () => {
    const server = setup();
    const { port } = await server.credentials();
    await takeListeningSocket();
    const blocker = net.createServer((socket) => socket.destroy());
    cleanup.push(
      () => new Promise<void>((resolve) => blocker.close(() => resolve())),
    );
    await new Promise<void>((resolve) =>
      blocker.listen(port, '127.0.0.1', () => resolve()),
    );

    const pending = server.reopen();
    await new Promise((resolve) => setTimeout(resolve, 250));
    await new Promise<void>((resolve) => server.close(() => resolve()));

    const [error, reopened] = await pending;
    expect({ error: error ?? undefined, reopened }).toEqual({
      error: undefined,
      reopened: false,
    });
  }, 15_000);

  it('reports an error when another web server holds the port', async () => {
    const server = setup();
    const { port } = await server.credentials();
    await takeListeningSocket();
    // Not via the recording spy, so it stays out of `listening`.
    const foreign = realCreateServer((_request, response) => {
      response.end('FOREIGN');
    });
    cleanup.push(
      () => new Promise<void>((resolve) => foreign.close(() => resolve())),
    );
    await new Promise<void>((resolve) =>
      foreign.listen(port, '127.0.0.1', () => resolve()),
    );

    const [error, reopened] = await server.reopen();
    expect(error?.message).toMatch(/EADDRINUSE/);
    expect(reopened ?? undefined).toBeUndefined();

    await new Promise<void>((resolve) => foreign.close(() => resolve()));
    const [again, listenedAgain] = await server.reopen();
    expect(again ?? undefined).toBeUndefined();
    expect(listenedAgain).toBe(true);
  }, 15_000);

  it('does not drop a server whose first probe was silent', async () => {
    const server = setup();
    await server.credentials();
    const live = listening[listening.length - 1];
    const [original] = live.listeners('request');
    if (typeof original !== 'function') throw new Error('no request handler');
    live.removeAllListeners('request');
    // The first request gets no answer: a busy thread looks like this.
    let swallowed = false;
    live.on('request', (request, response) => {
      if (!swallowed) {
        swallowed = true;
        return;
      }
      original(request, response);
    });

    expect(await server.reopen()).toEqual([null, false]);
    expect(listening).toHaveLength(1);
  }, 10_000);

  it('closes the lost server once across tries while the port stays taken', async () => {
    const server = setup();
    const { port } = await server.credentials();
    await takeListeningSocket();
    const blocker = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) =>
      blocker.listen(port, '127.0.0.1', () => resolve()),
    );
    cleanup.push(
      () => new Promise<void>((resolve) => blocker.close(() => resolve())),
    );
    const lost = listening[listening.length - 1];
    const close = vi.spyOn(lost, 'close');

    expect((await server.reopen())[1]).toBeNull();
    expect((await server.reopen())[1]).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('listens again on the same port when the lost server has no closeAllConnections', async () => {
    const server = setup();
    const { origin, port } = await server.credentials();
    // Older bare-http1 releases have no closeAllConnections().
    Object.defineProperty(
      listening[listening.length - 1],
      'closeAllConnections',
      {
        value: undefined,
        configurable: true,
      },
    );
    await takeListeningSocket();

    expect(await server.reopen()).toEqual([null, true]);

    expect(await server.credentials()).toMatchObject({ origin, port });
  }, 10_000);

  it('keeps a slow server and its running request', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reopen-'));
    const server = createReopenableLoopbackServer({ auth: false });
    server.mountDir('/', dir);
    cleanup.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const { origin } = await server.credentials();
    const live = listening[listening.length - 1];
    live.removeAllListeners('request');
    // Answers only after 2.5 s, as a busy thread would.
    let reached: () => void = () => {};
    const handlerReached = new Promise<void>((resolve) => (reached = resolve));
    live.on('request', (_request, response) => {
      reached();
      setTimeout(() => {
        response.end('slow');
      }, 2500);
    });

    const running = get(`${origin}/slow`);
    await handlerReached;
    async function reopenKeepsServer() {
      const [error, reopened] = await server.reopen();
      expect(error ?? undefined).toBeUndefined();
      expect(reopened).toBe(false);
    }
    await reopenKeepsServer();
    await reopenKeepsServer();

    expect(await running).toBe(200);
    expect(listening).toHaveLength(1);
  }, 15_000);
});
