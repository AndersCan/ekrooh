import { describe, expect, it } from 'vite-plus/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The real readdir/lstat wiring behind findSymlinks, on a real temp folder.
const modUrl = new URL('./fetch-prebuilds.mjs', import.meta.url).href;
const mod = await import(modUrl);

describe('fetch-prebuilds on disk', () => {
  it('finds symlinks on disk after extraction', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'ios/sub'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'ios/sub/file'), 'x');
      expect(mod.findSymlinks(dir)).toEqual([]);
      fs.symlinkSync('/etc', path.join(dir, 'ios/sub/escape'));
      expect(mod.findSymlinks(dir)).toEqual([
        path.join('ios', 'sub', 'escape'),
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
