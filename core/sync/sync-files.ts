import fs from 'bare-fs';
import { err, ok } from '../messages/errors';
import type { CoreError, Either } from '../messages/types';

export interface WriteTextOptions {
  text: string;
}

export interface RenameOptions {
  destination: string;
}

/** The file calls the sync modules make. A failure comes back as the left
 * half of the Either (the error's `code` is the fs code, e.g. ENOENT), never
 * as a throw. */
export interface SyncFiles {
  readText(file: string): Either<CoreError, string>;
  writeText(file: string, options: WriteTextOptions): Either<CoreError, true>;
  rename(from: string, options: RenameOptions): Either<CoreError, true>;
}

/** Runs one fs call, turning a throw into an error value. */
function attempt<T>(run: () => T): Either<CoreError, T> {
  try {
    return ok(run());
  } catch (error: unknown) {
    const code = Reflect.get(Object(error), 'code');
    const message = error instanceof Error ? error.message : String(error);
    return err(typeof code === 'string' ? code : 'sync/file-error', message);
  }
}

export interface ReplaceTextOptions {
  file: string;
  text: string;
}

/** Writes `text` to `${file}.tmp`, then renames it over `file`. */
export function replaceText(
  files: SyncFiles,
  options: ReplaceTextOptions,
): Either<CoreError, true> {
  const temporary = `${options.file}.tmp`;
  const write = files.writeText(temporary, { text: options.text });
  if (write[0]) return write;
  return files.rename(temporary, { destination: options.file });
}

export const unsafeSyncFiles: SyncFiles = {
  readText: (file) => attempt(() => String(fs.readFileSync(file, 'utf8'))),
  writeText: (file, options) =>
    attempt<true>(() => {
      fs.writeFileSync(file, options.text);
      return true;
    }),
  rename: (from, options) =>
    attempt<true>(() => {
      fs.renameSync(from, options.destination);
      return true;
    }),
};
