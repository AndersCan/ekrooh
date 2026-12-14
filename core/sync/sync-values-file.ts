import path from 'bare-path';
import { err, ok } from '../messages/errors';
import type { CoreError, Either } from '../messages/types';
import { replaceText, type SyncFiles } from './sync-files';

const FILE_NAME = 'ekrooh-sync-values.json';

export interface LoadSelfValueOptions<T> {
  parse: (raw: unknown) => T | undefined;
  files: SyncFiles;
}

/** Reads this device's last published value. Missing, unreadable or rejected
 * values give undefined (one warning when a file existed but is unusable). */
export function loadSelfValue<T>(
  storage: string | undefined,
  options: LoadSelfValueOptions<T>,
): T | undefined {
  if (storage === undefined || storage === '') return undefined;
  const file = path.join(storage, FILE_NAME);
  const { parse } = options;
  const [readError, text] = options.files.readText(file);
  if (readError) {
    if (readError.code !== 'ENOENT') {
      console.warn(`[sync] could not read ${file}; starting without it`);
    }
    return undefined;
  }
  let value: T | undefined;
  try {
    const record: unknown = JSON.parse(text);
    if ((record as { version?: unknown }).version === 1) {
      value = parse((record as { self?: unknown }).self);
    }
  } catch {
    value = undefined;
  }
  if (value === undefined) {
    console.warn(`[sync] ${file} is unreadable; starting without it`);
  }
  return value;
}

export interface SaveSelfValueOptions {
  value: unknown;
  files: SyncFiles;
}

/** Writes this device's value through a tmp file + rename. Without a storage
 * directory nothing is written (in memory by design). */
export function saveSelfValue(
  storage: string | undefined,
  options: SaveSelfValueOptions,
): Either<CoreError, true> {
  if (storage === undefined || storage === '') return ok(true);
  const file = path.join(storage, FILE_NAME);
  let text: string;
  try {
    text = JSON.stringify({ version: 1, self: options.value });
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return err('sync/save-failed', `Could not save ${file}: ${reason}`);
  }
  const [error] = replaceText(options.files, { file, text });
  if (error) {
    return err('sync/save-failed', `Could not save ${file}: ${error.message}`);
  }
  return ok(true);
}
