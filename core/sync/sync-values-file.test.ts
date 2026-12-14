import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createFakeSyncFiles, type FakeSyncFiles } from './fake-sync-files';
import { loadSelfValue, saveSelfValue } from './sync-values-file';

const parse = (raw: unknown) =>
  typeof raw === 'object' && raw !== null ? raw : undefined;

describe('sync values file', () => {
  const dir = '/fake/storage';
  const file = path.join(dir, 'ekrooh-sync-values.json');
  let files: FakeSyncFiles;
  beforeEach(() => {
    files = createFakeSyncFiles();
    vi.restoreAllMocks();
  });

  it('reads back what it saved', () => {
    const [saveError, saved] = saveSelfValue(dir, { value: { tea: 2 }, files });
    expect({ failed: Boolean(saveError), saved }).toEqual({
      failed: false,
      saved: true,
    });
    expect(loadSelfValue(dir, { parse, files })).toEqual({ tea: 2 });
    expect([...files.texts.keys()]).toEqual([file]);
  });

  it('writes through a tmp file and renames it onto the value file', () => {
    saveSelfValue(dir, { value: { tea: 3 }, files });
    expect(files.writes).toEqual([`${file}.tmp`]);
    expect(files.texts.has(`${file}.tmp`)).toBe(false);
  });

  it('refuses a value that cannot be written and reports sync/save-failed', () => {
    files.failWrites = true;
    const [error, saved] = saveSelfValue(dir, { value: { tea: 4 }, files });
    expect({ code: error?.code, saved: Boolean(saved) }).toEqual({
      code: 'sync/save-failed',
      saved: false,
    });
    expect(files.texts.has(file)).toBe(false);
  });

  it('starts empty and warns on a JSON null', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    files.texts.set(file, 'null');
    expect(loadSelfValue(dir, { parse, files })).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('starts empty and warns once when the file cannot be read', () => {
    const original = console.warn;
    const warnings: unknown[] = [];
    console.warn = (message: unknown) => {
      warnings.push(message);
    };
    try {
      files.texts.set(file, '{"version":1,"self":{"tea":2}}');
      files.failReads = true;
      expect(loadSelfValue(dir, { parse, files })).toBeUndefined();
      expect(warnings).toHaveLength(1);
    } finally {
      console.warn = original;
    }
  });
});
