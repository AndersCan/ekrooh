import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createFakeSyncFiles, type FakeSyncFiles } from './fake-sync-files';
import { loadSyncState, saveSyncState } from './sync-state-file';

const dir = '/fake/storage';
const file = () => path.join(dir, 'ekrooh-sync.json');
let files: FakeSyncFiles;
beforeEach(() => {
  files = createFakeSyncFiles();
  vi.restoreAllMocks();
});

describe('sync state file', () => {
  it('creates identity and room when missing, and reuses them', () => {
    const [e1, a] = loadSyncState(dir, { files });
    expect(e1).toBeNull();
    expect(a?.seed).toMatch(/^[0-9a-f]{64}$/);
    expect(a?.room).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.parse(files.readText(file()))).toEqual(a);
    const [, b] = loadSyncState(dir, { files });
    expect(b).toEqual(a);
  });

  it('warns and replaces a corrupt file', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    files.texts.set(file(), '{nope');
    const [error, state] = loadSyncState(dir, { files });
    expect(error).toBeNull();
    expect(warn.mock.calls[0]?.[0]).toContain('is unreadable');
    expect(JSON.parse(files.readText(file()))).toEqual(state);
  });

  it('replaces a file with wrong field shapes', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    files.texts.set(file(), JSON.stringify({ version: 1, seed: 'x', room: 1 }));
    const [error, state] = loadSyncState(dir, { files });
    expect(error).toBeNull();
    expect(state?.seed).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a newer version and leaves the file untouched', () => {
    const text = JSON.stringify({ version: 2, seed: 'x', room: 'y' });
    files.texts.set(file(), text);
    const [error, state] = loadSyncState(dir, { files });
    expect(state).toBeNull();
    expect(error?.code).toBe('sync/state-version');
    expect(files.readText(file())).toBe(text);
    expect(files.writes).toEqual([]);
  });

  it('works in memory when the directory is unwritable or absent', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    files.failWrites = true;
    const [e1, s1] = loadSyncState(path.join(dir, 'missing'), { files });
    expect(e1).toBeNull();
    expect(s1?.room).toMatch(/^[0-9a-f]{32}$/);
    const [e2, s2] = loadSyncState(undefined, { files });
    expect(e2).toBeNull();
    expect(s2?.seed).toHaveLength(64);
    expect(saveSyncState(undefined, { state: s2!, files })).toBe(false);
    expect(files.writes).toEqual([]);
  });
});
