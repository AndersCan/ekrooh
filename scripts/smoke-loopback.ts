import fs from 'bare-fs';
import os from 'bare-os';
import path from 'bare-path';
import http from 'bare-http1';
import tcp from 'bare-tcp';
import ws from 'bare-ws';
import { TextEncoder, TextDecoder } from 'bare-encoding';
import { createLoopbackServer } from '../core/server/static-file-server';
import { MessageType, MessageProtocol } from '../core/messages';
import { toBytes } from '../core/messages/bytes';

interface RequestOptions {
  method: 'GET' | 'POST';
  urlPath: string;
  headers?: Record<string, string>;
  body?: string;
}

interface Reply {
  status: number;
  headers: Record<string, string | string[]>;
  body: string;
}

interface WsOutcome {
  opened: boolean;
  error?: string;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopback-smoke-'));
fs.writeFileSync(path.join(dir, 'index.html'), '<html>index</html>');
fs.writeFileSync(path.join(dir, 'app.js'), 'console.log("app")');
fs.mkdirSync(path.join(dir, 'assets'));
fs.writeFileSync(path.join(dir, 'assets', 'main.js'), 'export const x = 1');
// The gated media file lives outside the public root: a gated file inside it
// is refused through the public mount (R-17), so it must not double as /app.js.
const mediaDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'loopback-smoke-media-'),
);
fs.writeFileSync(path.join(mediaDir, 'sample.png'), 'console.log("app")');

interface CheckOptions {
  ok: boolean;
}

let failures = 0;
function check(name: string, options: CheckOptions): void {
  const verdict = options.ok ? 'PASS' : 'FAIL';
  console.log(`${verdict} ${name}`);
  if (!options.ok) failures++;
}

const server = createLoopbackServer({ auth: true });
server.mountDir('/', dir, { public: true });
// Media is a session-scoped file mount: requires auth even with the public
// web app.
server.mount('/media/sample.png', path.join(mediaDir, 'sample.png'));
// Echo handler so the WS path round-trips without the plugin router.
server.onConnection((socket) => {
  socket.on('data', (raw) => socket.write(toBytes(raw)));
});
const creds = await server.credentials();
console.log('origin:', creds.origin, 'token len:', creds.token.length);

function request(options: RequestOptions): Promise<Reply> {
  return new Promise<Reply>((resolve, reject) => {
    const clientRequest = http.request(
      `${creds.origin}${options.urlPath}`,
      { method: options.method },
      (response) => {
        let body = '';
        response.on('data', (c) => (body += c));
        response.on('end', () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body,
          }),
        );
      },
    );
    clientRequest.on('error', reject);
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      clientRequest.setHeader(key, value);
    }
    if (options.body) clientRequest.end(options.body);
    else clientRequest.end();
  });
}

// 1. Web app (directory mount) is public: a fresh WebView must load the page
// before it can /login.
let reply = await request({ method: 'GET', urlPath: '/' });
check('public web app -> 200 index', {
  ok: reply.status === 200 && reply.body === '<html>index</html>',
});

// 2. Media (file mount) without auth -> 401
reply = await request({ method: 'GET', urlPath: '/media/sample.png' });
check('media without auth -> 401', { ok: reply.status === 401 });

// 3. The raw session token never logs a page in; the bootstrap nonce does,
// once.
reply = await request({ method: 'POST', urlPath: '/login', body: creds.token });
check('login with the raw token -> 401', { ok: reply.status === 401 });
reply = await request({
  method: 'POST',
  urlPath: '/login',
  body: creds.bootstrap,
});
check('login with the bootstrap nonce -> 200', { ok: reply.status === 200 });
const setCookie = [reply.headers['set-cookie'] ?? []].flat()[0] ?? '';
check('login sets the per-port session cookie', {
  ok: setCookie.startsWith(`bare_session_${creds.port}=`),
});
check('cookie is HttpOnly', { ok: setCookie.includes('HttpOnly') });
check('cookie is SameSite=Strict', {
  ok: setCookie.includes('SameSite=Strict'),
});

// 4. Wrong credential -> 401; a replayed nonce -> 409
reply = await request({ method: 'POST', urlPath: '/login', body: 'nope' });
check('bad login -> 401', { ok: reply.status === 401 });
reply = await request({
  method: 'POST',
  urlPath: '/login',
  body: creds.bootstrap,
});
check('replayed bootstrap nonce -> 409', { ok: reply.status === 409 });

// 5. Cookie auth serves media
const cookie = setCookie.split(';')[0];
reply = await request({
  method: 'GET',
  urlPath: '/media/sample.png',
  headers: { cookie },
});
check('media with cookie -> 200', {
  ok: reply.status === 200 && reply.body === 'console.log("app")',
});

// 6. A token in the URL is never accepted
reply = await request({
  method: 'GET',
  urlPath: `/media/sample.png?token=${creds.token}`,
});
check('query token -> 401', { ok: reply.status === 401 });

// 7. Header token fallback works on protected mounts
reply = await request({
  method: 'GET',
  urlPath: '/media/sample.png',
  headers: { 'X-Bare-Token': creds.token },
});
check('header token -> 200 media', {
  ok: reply.status === 200 && reply.body === 'console.log("app")',
});

// 8. Traversal is rejected outright (raw request line — the HTTP client
// normalizes `..` away before sending)
const port = Number(creds.origin.slice(creds.origin.lastIndexOf(':') + 1));
interface RawStatusOptions {
  host?: string;
}

function rawStatus(
  target: string,
  options: RawStatusOptions = {},
): Promise<string> {
  const host = options.host ?? `127.0.0.1:${port}`;
  return new Promise<string>((resolve, reject) => {
    let data = '';
    const socket = tcp.connect({ host: '127.0.0.1', port });
    socket.on('connect', () =>
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
      ),
    );
    socket.on('data', (d) => {
      data += String(d);
      // The server keeps the connection alive after responding; resolve on
      // the first complete status line.
      if (data.includes('\r\n')) {
        socket.destroy();
        resolve(data.split('\r\n')[0]);
      }
    });
    socket.on('error', reject);
    setTimeout(() => {
      if (!data) reject(new Error('raw request timeout'));
    }, 3000);
  });
}
check('traversal rejected', {
  ok: /400/.test(await rawStatus('/../etc/passwd')),
});
check('encoded traversal rejected', {
  ok: /400/.test(await rawStatus('/%2e%2e/etc/passwd')),
});
check('DNS-rebinding Host rejected', {
  ok: /403/.test(await rawStatus('/', { host: 'evil.example' })),
});

// 9. SPA fallback: unknown navigation path serves index.html
reply = await request({
  method: 'GET',
  urlPath: '/some/route',
  headers: { cookie, accept: 'text/html,application/xhtml+xml' },
});
check('SPA fallback -> index', {
  ok: reply.status === 200 && reply.body === '<html>index</html>',
});

// 10. Missing asset (no text/html Accept) -> 404
reply = await request({
  method: 'GET',
  urlPath: '/assets/missing.js',
  headers: { cookie },
});
check('missing asset -> 404', { ok: reply.status === 404 });

// 11. Range request
reply = await request({
  method: 'GET',
  urlPath: '/app.js',
  headers: { cookie, range: 'bytes=0-3' },
});
check('range -> 206 partial', {
  ok: reply.status === 206 && reply.body === 'cons',
});
check('content-range present', {
  ok: typeof reply.headers['content-range'] === 'string',
});

// 12. Overlong range is clamped to the file size
reply = await request({
  method: 'GET',
  urlPath: '/app.js',
  headers: { cookie, range: 'bytes=2-500' },
});
check('overlong range clamped -> 206', { ok: reply.status === 206 });
check('overlong range body length', {
  ok: reply.body.length === 'console.log("app")'.length - 2,
});

// 13. MIME types
reply = await request({
  method: 'GET',
  urlPath: '/app.js',
  headers: { cookie },
});
check('js mime', { ok: reply.headers['content-type'] === 'text/javascript' });
reply = await request({
  method: 'GET',
  urlPath: '/assets/main.js',
  headers: { cookie },
});
check('asset mime', {
  ok: reply.headers['content-type'] === 'text/javascript',
});

// 14. No-referrer on responses
reply = await request({
  method: 'GET',
  urlPath: '/app.js',
  headers: { cookie },
});
check('referrer-policy no-referrer', {
  ok: reply.headers['referrer-policy'] === 'no-referrer',
});

// 15. WS with the header token from the bound origin -> handshake, echo
const protocol = new MessageProtocol({
  encode: (str) => new TextEncoder().encode(str),
  decode: (bytes) => new TextDecoder().decode(bytes),
});
const wsResult = await new Promise<WsOutcome>((resolve) => {
  const socket = new ws.Socket(`${creds.origin}/ws`, {
    headers: { Origin: creds.origin, 'X-Bare-Token': creds.token },
  });
  let done = false;
  function finish(outcome: WsOutcome): void {
    if (!done) {
      done = true;
      resolve(outcome);
    }
  }
  socket.write(
    protocol.encode(
      MessageType.ENVELOPE,
      {
        type: 'INVOKE_REQUEST',
        pluginId: 'core.health',
        event: 'health.ping',
        requestId: 'smoke-1',
        args: { message: 'hi' },
      },
      null,
    ),
  );
  socket.on('data', () => finish({ opened: true }));
  socket.on('error', (e) => finish({ opened: false, error: e.message }));
  socket.on('close', () => finish({ opened: false, error: 'closed' }));
  setTimeout(() => finish({ opened: false, error: 'timeout' }), 3000);
});
check('ws with token opens and receives a frame', {
  ok: wsResult.opened === true,
});

// 16. WS without token is rejected
const noAuthWs = await new Promise<WsOutcome>((resolve) => {
  const socket = new ws.Socket(`${creds.origin}/ws`, {
    headers: { Origin: creds.origin },
  });
  let done = false;
  function finish(outcome: WsOutcome): void {
    if (!done) {
      done = true;
      resolve(outcome);
    }
  }
  socket.write(new Uint8Array([1]));
  socket.on('open', () => finish({ opened: true }));
  socket.on('error', (e) => finish({ opened: false, error: e.message }));
  socket.on('close', () => finish({ opened: false, error: 'closed' }));
  setTimeout(() => finish({ opened: false, error: 'timeout' }), 3000);
});
check('ws without token is rejected', { ok: noAuthWs.opened === false });

// 17. Dev mode (auth off): a cross-origin WS upgrade from the allowed Vite dev
// server origin completes; any other page origin is still refused.
const dev = createLoopbackServer({
  auth: false,
  port: 0,
  allowedOrigins: ['http://localhost:5173'],
});
dev.mountDir('/', dir, { public: true });
const devCreds = await dev.credentials();
function devUpgrade(pageOrigin: string): Promise<string> {
  return new Promise<string>((resolve) => {
    let data = '';
    const socket = tcp.connect({ host: '127.0.0.1', port: devCreds.port });
    socket.on('connect', () =>
      socket.write(
        [
          'GET /ws HTTP/1.1',
          `Host: 127.0.0.1:${devCreds.port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version: 13',
          `Origin: ${pageOrigin}`,
          '\r\n',
        ].join('\r\n'),
      ),
    );
    socket.on('data', (d) => {
      data += String(d);
      if (data.includes('\r\n')) {
        socket.destroy();
        resolve(data);
      }
    });
    socket.on('error', () => resolve(''));
    setTimeout(() => {
      if (!data) resolve('');
    }, 3000);
  });
}
check('dev cross-origin WS upgrade succeeds', {
  ok: /101/.test((await devUpgrade('http://localhost:5173')).split('\r\n')[0]),
});
check('dev WS upgrade from a foreign page origin is refused', {
  ok: !/101/.test((await devUpgrade('http://evil.example')).split('\r\n')[0]),
});
await new Promise((resolve) => dev.close(resolve));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
await new Promise((resolve) => server.close(resolve));
if (failures > 0) throw new Error(`${failures} smoke failures`);
