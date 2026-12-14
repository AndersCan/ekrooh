import fs from 'bare-fs';

export interface WriteTextOptions {
  text: string;
}

export interface RenameOptions {
  destination: string;
}

/** The file calls the sync modules make. Errors carry a `code` like fs does. */
export interface SyncFiles {
  readText(file: string): string;
  writeText(file: string, options: WriteTextOptions): void;
  rename(from: string, options: RenameOptions): void;
}

export const unsafeSyncFiles: SyncFiles = {
  readText: (file) => String(fs.readFileSync(file, 'utf8')),
  writeText: (file, options) => fs.writeFileSync(file, options.text),
  rename: (from, options) => fs.renameSync(from, options.destination),
};
