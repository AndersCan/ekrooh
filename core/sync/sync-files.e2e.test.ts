import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { unsafeSyncFiles } from './sync-files';

describe('sync files on disk', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-files-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reports ENOENT for a missing file', () => {
    const [error, text] = unsafeSyncFiles.readText(path.join(dir, 'nope.json'));
    expect(text).toBeNull();
    expect(error?.code).toBe('ENOENT');
  });

  it('writes, renames and reads back the text', () => {
    const file = path.join(dir, 'state.json');
    const tmp = `${file}.tmp`;
    expect(unsafeSyncFiles.writeText(tmp, { text: '{"a":1}' })).toEqual([
      null,
      true,
    ]);
    expect(unsafeSyncFiles.rename(tmp, { destination: file })).toEqual([
      null,
      true,
    ]);
    expect(unsafeSyncFiles.readText(file)).toEqual([null, '{"a":1}']);
  });

  it('returns an error value when the folder is missing', () => {
    const file = path.join(dir, 'missing', 'state.json');
    const [error, ok] = unsafeSyncFiles.writeText(file, { text: 'x' });
    expect(ok).toBeNull();
    expect(error?.code).toBe('ENOENT');
  });
});
