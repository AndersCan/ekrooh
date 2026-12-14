import { describe, expect, it, vi } from 'vite-plus/test';
import fs from 'node:fs';
import path from 'node:path';

// Pins the archive checks in fetch-prebuilds.ts (G-9).
const modUrl = new URL('./fetch-prebuilds.ts', import.meta.url).href;
const mod = await import(modUrl);

describe('fetch-prebuilds archive checks', () => {
  it('fails closed on a placeholder, missing or wrong SHA-256', () => {
    const real = 'a'.repeat(64);
    expect(() =>
      mod.verifySha256({ name: 'x', expected: undefined, actual: real }),
    ).toThrow(/no real SHA-256/);
    expect(() =>
      mod.verifySha256({ name: 'x', expected: 'TODO', actual: real }),
    ).toThrow(/no real SHA-256/);
    expect(() =>
      mod.verifySha256({ name: 'x', expected: 'b'.repeat(64), actual: real }),
    ).toThrow(/FAILED/);
    expect(() =>
      mod.verifySha256({
        name: 'x',
        expected: real.toUpperCase(),
        actual: real,
      }),
    ).not.toThrow();
  });

  it('refuses entries that escape the target dir', () => {
    expect(() =>
      mod.checkEntryNames(['android/bare-kit/classes.jar']),
    ).not.toThrow();
    for (const bad of [
      '../evil',
      'android/../../evil',
      '/etc/passwd',
      'android\\..\\evil',
      'C:/evil',
    ]) {
      expect(() => mod.checkEntryNames(['ios/ok', bad]), bad).toThrow(
        /outside/,
      );
    }
  });

  it('spots symlink entries in a zipinfo listing', () => {
    const listing = [
      'Archive:  prebuilds.zip',
      '-rw-r--r--  3.0 unx     1234 bx defN 25-Jan-01 00:00 android/bare-kit/classes.jar',
      'lrwxrwxrwx  3.0 unx       12 bx stor 25-Jan-01 00:00 ios/link to dir',
      'drwxr-xr-x  3.0 unx        0 bx stor 25-Jan-01 00:00 ios/',
      '3 files, 1246 bytes uncompressed',
    ].join('\n');
    expect(mod.symlinkEntries(listing)).toEqual(['ios/link to dir']);
  });

  describe('findSymlinks on a fake tree', () => {
    // Nested objects are directories; 'file' and 'link' are leaves.
    const DIR = path.join('/fake', 'prebuilds');
    type FakeNode = 'file' | 'link' | FakeTree;
    interface FakeTree {
      [name: string]: FakeNode;
    }
    function fakeIo(tree: FakeTree) {
      const reads: string[] = [];
      const stats: string[] = [];
      function nodeAt(target: string): FakeNode {
        let node: FakeNode = tree;
        for (const segment of path.relative(DIR, target).split(path.sep)) {
          if (segment && typeof node !== 'string') node = node[segment];
        }
        return node;
      }
      function readdir(target: string): string[] {
        reads.push(target);
        const node = nodeAt(target);
        return typeof node === 'string' ? [] : Object.keys(node);
      }
      function lstat(target: string) {
        stats.push(target);
        const node = nodeAt(target);
        return {
          isSymbolicLink: () => node === 'link',
          isDirectory: () => typeof node === 'object',
        };
      }
      return { reads, stats, readdir, lstat };
    }

    it('reports nothing when there are no symlinks', () => {
      const io = fakeIo({ ios: { sub: { file: 'file' } } });
      expect(mod.findSymlinks(DIR, io)).toEqual([]);
    });

    it('reports a symlink nested in a subfolder by relative path', () => {
      const io = fakeIo({ ios: { sub: { file: 'file', escape: 'link' } } });
      expect(mod.findSymlinks(DIR, io)).toEqual([
        path.join('ios', 'sub', 'escape'),
      ]);
    });

    it('reports a symlinked directory without descending into it', () => {
      const io = fakeIo({ ios: { dirlink: 'link' } });
      expect(mod.findSymlinks(DIR, io)).toEqual([path.join('ios', 'dirlink')]);
      expect(io.reads).toEqual([DIR, path.join(DIR, 'ios')]);
    });

    it('passes absolute paths under dir to both handlers', () => {
      const io = fakeIo({ ios: { sub: { file: 'file', escape: 'link' } } });
      mod.findSymlinks(DIR, io);
      const ios = path.join(DIR, 'ios');
      const sub = path.join(ios, 'sub');
      expect({ reads: io.reads, stats: io.stats }).toEqual({
        reads: [DIR, ios, sub],
        stats: [ios, sub, path.join(sub, 'file'), path.join(sub, 'escape')],
      });
    });
  });

  it('derives the destination dirs it replaces from the lockfile patterns', () => {
    const lock = JSON.parse(
      fs.readFileSync(
        new URL('./prebuilds.lock.json', import.meta.url),
        'utf8',
      ),
    );
    const patterns = lock.artifacts['prebuilds.zip'].extract;
    expect(mod.extractRoots(patterns)).toEqual(['android', 'ios']);
    expect(() => mod.extractRoots(['*/x'])).toThrow(/Bad extract/);
    expect(() => mod.extractRoots(['../x'])).toThrow(/Bad extract/);
  });
});

describe('fetch-prebuilds download', () => {
  const args = { repo: 'o/r', version: 'v1', assetName: 'a.zip' };
  const direct = 'https://github.com/o/r/releases/download/v1/a.zip';
  const api = 'https://api.github.com/repos/o/r/releases/tags/v1';
  const assetApi = 'https://api.github.com/repos/o/r/releases/assets/7';
  const bytes = (text: string) => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  });
  const status = (code: number) => ({ ok: false, status: code });
  function run(answers: Record<string, unknown[]>) {
    const calls: string[] = [];
    const logs: string[] = [];
    function fetchImpl(url: string) {
      calls.push(url);
      const next = answers[url]?.shift();
      if (next instanceof Error) throw next;
      return next ?? status(404);
    }
    const result = mod.downloadAsset({
      ...args,
      fetchImpl,
      sleep: async () => {},
      log: (message: string) => logs.push(message),
    });
    return { calls, logs, result };
  }

  it('retries the download URL on 5xx and network errors', async () => {
    const { calls, result } = run({
      [direct]: [status(504), new Error('fetch failed'), bytes('zip')],
    });
    expect((await result).toString()).toBe('zip');
    expect(calls).toEqual([direct, direct, direct]);
  });

  it('falls back to the API asset when the download URL keeps failing', async () => {
    const { calls, result } = run({
      [direct]: [status(504), status(504), status(504), status(504)],
      [api]: [
        bytes(JSON.stringify({ assets: [{ name: 'a.zip', url: assetApi }] })),
      ],
      [assetApi]: [bytes('zip')],
    });
    expect((await result).toString()).toBe('zip');
    expect(calls.slice(-2)).toEqual([api, assetApi]);
  });

  it('reports a thrown Error by its own message when retrying', async () => {
    const { logs, result } = run({
      [direct]: [new Error('fetch failed'), bytes('zip')],
    });
    expect((await result).toString()).toBe('zip');
    expect(logs).toEqual([
      `Fetching ${direct} ...`,
      `  GET ${direct} -> fetch failed; retrying in 2 s`,
    ]);
  });

  it('hands the direct failure message to the API fallback unchanged', async () => {
    const { logs, result } = run({
      [direct]: [status(404)],
      [api]: [bytes(JSON.stringify({ assets: [] }))],
    });
    await expect(result).rejects.toThrow(/no asset a\.zip/);
    expect(logs).toEqual([
      `Fetching ${direct} ...`,
      `GET ${direct} -> HTTP 404; trying the GitHub API (${api}) ...`,
    ]);
  });

  it('waits the default retry delay before the next attempt', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      function fetchImpl(url: string) {
        calls.push(url);
        return url === direct
          ? status(504)
          : bytes(JSON.stringify({ assets: [] }));
      }
      const settled = mod
        .downloadAsset({ ...args, fetchImpl, log: () => {} })
        .then(
          () => 'resolved',
          (err: Error) => err.message,
        );
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1999);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(2);
      await vi.runAllTimersAsync();
      expect(await settled).toBe(`Release v1 of o/r has no asset a.zip`);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry a 404 and fails when the API has no such asset', async () => {
    const { calls, result } = run({
      [direct]: [status(404)],
      [api]: [bytes(JSON.stringify({ assets: [] }))],
    });
    await expect(result).rejects.toThrow(/no asset a\.zip/);
    expect(calls).toEqual([direct, api]);
  });
});
