import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createFakeSyncFiles, type FakeSyncFiles } from './fake-sync-files';
import {
  loadSyncState,
  saveSyncState,
  type SyncState,
} from './sync-state-file';

const dir = '/fake/storage';
let files: FakeSyncFiles;
beforeEach(() => {
  files = createFakeSyncFiles();
  vi.restoreAllMocks();
});

function file(): string {
  return path.join(dir, 'ekrooh-sync.json');
}

/** The text stored at the state file, or '' when none. */
function stored(): string {
  return files.texts.get(file()) ?? '';
}

describe('sync state file', () => {
  it('creates identity and room when missing, and reuses them', () => {
    const [firstError, a] = loadSyncState(dir, { files });
    expect(firstError).toBeNull();
    expect(a?.seed).toMatch(/^[0-9a-f]{64}$/);
    expect(a?.room).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.parse(stored())).toEqual(a);
    const [, b] = loadSyncState(dir, { files });
    expect(b).toEqual(a);
    if (a === null) throw new Error('no state');
    expect(saveSyncState(dir, { state: a, files })).toBe(true);
  });

  it('warns and replaces a corrupt file', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    files.texts.set(file(), '{nope');
    const [error, state] = loadSyncState(dir, { files });
    expect(error).toBeNull();
    expect(warn.mock.calls[0]?.[0]).toContain('is unreadable');
    expect(JSON.parse(stored())).toEqual(state);
  });

  it('writes through a tmp file and renames it onto the state file', () => {
    loadSyncState(dir, { files });
    expect(files.writes).toEqual([`${file()}.tmp`]);
    expect(files.texts.has(`${file()}.tmp`)).toBe(false);
  });

  it('returns false and warns once when a save cannot be written', async () => {
    vi.resetModules();
    const fresh = await import('./sync-state-file');
    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (message: unknown) => {
      warnings.push(message);
    };
    try {
      files.failWrites = true;
      const state: SyncState = {
        version: 1,
        seed: 'a'.repeat(64),
        room: 'b'.repeat(32),
      };
      expect(fresh.saveSyncState(dir, { state, files })).toBe(false);
      expect(fresh.saveSyncState(dir, { state, files })).toBe(false);
      expect(warnings).toHaveLength(1);
    } finally {
      console.warn = original;
    }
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
    expect(stored()).toBe(text);
    expect(files.writes).toEqual([]);
  });

  it('works in memory when the directory is unwritable or absent', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    files.failWrites = true;
    const [missingError, missingState] = loadSyncState(
      path.join(dir, 'missing'),
      { files },
    );
    expect(missingError).toBeNull();
    expect(missingState?.room).toMatch(/^[0-9a-f]{32}$/);
    const [memoryError, memoryState] = loadSyncState(undefined, { files });
    expect(memoryError).toBeNull();
    if (memoryState === null) throw new Error('no in-memory state');
    expect(memoryState.seed).toHaveLength(64);
    expect(saveSyncState(undefined, { state: memoryState, files })).toBe(false);
    expect(files.writes).toEqual([]);
  });
});
