import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { replaceText, unsafeSyncFiles } from './sync-files';

describe('sync files on disk', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-files-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reports ENOENT for a missing file', () => {
    const [error, text] = unsafeSyncFiles.readText(path.join(dir, 'nope.json'));
    expect({ code: error?.code, hasText: Boolean(text) }).toEqual({
      code: 'ENOENT',
      hasText: false,
    });
  });

  it('writes, renames and reads back the text', () => {
    const file = path.join(dir, 'state.json');
    const temporary = `${file}.tmp`;
    const written = unsafeSyncFiles.writeText(temporary, { text: '{"a":1}' });
    const renamed = unsafeSyncFiles.rename(temporary, { destination: file });
    const [readError, text] = unsafeSyncFiles.readText(file);
    expect({
      written: [Boolean(written[0]), written[1]],
      renamed: [Boolean(renamed[0]), renamed[1]],
      read: [Boolean(readError), text],
    }).toEqual({
      written: [false, true],
      renamed: [false, true],
      read: [false, '{"a":1}'],
    });
  });

  it('replaces a file through a temporary copy', () => {
    const file = path.join(dir, 'state.json');
    const [replaceError, replaced] = replaceText(unsafeSyncFiles, {
      file,
      text: '{"b":2}',
    });
    const [readError, text] = unsafeSyncFiles.readText(file);
    expect({
      replaced: [Boolean(replaceError), replaced],
      read: [Boolean(readError), text],
      leftover: fs.existsSync(`${file}.tmp`),
    }).toEqual({
      replaced: [false, true],
      read: [false, '{"b":2}'],
      leftover: false,
    });
  });

  it('returns an error value when the folder is missing', () => {
    const file = path.join(dir, 'missing', 'state.json');
    const [error, written] = unsafeSyncFiles.writeText(file, { text: 'x' });
    expect({
      code: error?.code,
      message: error?.message.startsWith('ENOENT'),
      written: Boolean(written),
    }).toEqual({ code: 'ENOENT', message: true, written: false });
  });

  it('reports the failure when the replace cannot write', () => {
    const file = path.join(dir, 'missing', 'state.json');
    const [error, replaced] = replaceText(unsafeSyncFiles, {
      file,
      text: 'x',
    });
    expect({ code: error?.code, replaced: Boolean(replaced) }).toEqual({
      code: 'ENOENT',
      replaced: false,
    });
  });
});
