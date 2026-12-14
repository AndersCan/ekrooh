import type { SyncFiles } from './sync-files';

/** An in-memory SyncFiles. `texts` holds the files; `writes` lists every
 * path written; set `failWrites` to make writes fail, as in an unwritable
 * folder. */
export interface FakeSyncFiles extends SyncFiles {
  texts: Map<string, string>;
  writes: string[];
  failWrites: boolean;
}

export function createFakeSyncFiles(): FakeSyncFiles {
  const fake: FakeSyncFiles = {
    texts: new Map(),
    writes: [],
    failWrites: false,
    readText(file) {
      const text = fake.texts.get(file);
      if (text === undefined) {
        throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
      }
      return text;
    },
    writeText(file, options) {
      if (fake.failWrites) throw new Error(`EACCES: ${file}`);
      fake.writes.push(file);
      fake.texts.set(file, options.text);
    },
    rename(from, options) {
      const text = fake.readText(from);
      fake.texts.delete(from);
      fake.texts.set(options.destination, text);
    },
  };
  return fake;
}
