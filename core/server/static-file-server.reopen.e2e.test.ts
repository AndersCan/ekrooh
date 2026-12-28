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
});
