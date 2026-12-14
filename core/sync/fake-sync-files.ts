import { err, ok } from '../messages/errors';
import type { SyncFiles } from './sync-files';

/** An in-memory SyncFiles. `texts` holds the files; `writes` lists every
 * path written; set `failWrites` to make writes fail, as in an unwritable
 * folder. */
export interface FakeSyncFiles extends SyncFiles {
  texts: Map<string, string>;
  writes: string[];
  failWrites: boolean;
  failReads: boolean;
}

export function createFakeSyncFiles(): FakeSyncFiles {
  const fake: FakeSyncFiles = {
    texts: new Map(),
    writes: [],
    failWrites: false,
    failReads: false,
    readText(file) {
      if (fake.failReads) return err('EACCES', `EACCES: ${file}`);
      const text = fake.texts.get(file);
      if (text === undefined) return err('ENOENT', `ENOENT: ${file}`);
      return ok(text);
    },
    writeText(file, options) {
      if (fake.failWrites) return err('EACCES', `EACCES: ${file}`);
      fake.writes.push(file);
      fake.texts.set(file, options.text);
      return ok(true);
    },
    rename(from, options) {
      const text = fake.texts.get(from);
      if (text === undefined) return err('ENOENT', `ENOENT: ${from}`);
      fake.texts.delete(from);
      fake.texts.set(options.destination, text);
      return ok(true);
    },
  };
  return fake;
}
