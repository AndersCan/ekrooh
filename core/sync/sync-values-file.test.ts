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
    expect(saveSelfValue(dir, { value: { tea: 2 }, files })).toEqual([
      null,
      true,
    ]);
    expect(loadSelfValue(dir, { parse, files })).toEqual({ tea: 2 });
    expect([...files.texts.keys()]).toEqual([file]);
  });

  it('starts empty and warns on a JSON null', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    files.texts.set(file, 'null');
    expect(loadSelfValue(dir, { parse, files })).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
