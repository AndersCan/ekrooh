import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processEnv } from './env';

/** Makes a fresh temp folder and returns its path. */
export function unsafeMakeTempFolder(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ekrooh-test-home-'));
}

/** Removes a folder and everything in it. */
export function unsafeRemoveFolder(folder: string): void {
  fs.rmSync(folder, { recursive: true, force: true });
}

type IsolateTestHomeOptions = {
  variables?: NodeJS.ProcessEnv;
  makeTempFolder?: () => string;
  removeFolder?: (folder: string) => void;
};

/**
 * Points the config folders at one fresh temp root. The subfolders are NOT
 * created, so a test that reads a config file there fails loudly with ENOENT.
 */
export function isolateTestHome(
  options: IsolateTestHomeOptions = {},
): () => void {
  const variables = options.variables ?? processEnv;
  const makeTempFolder = options.makeTempFolder ?? unsafeMakeTempFolder;
  const removeFolder = options.removeFolder ?? unsafeRemoveFolder;

  const root = makeTempFolder();
  variables.XDG_CONFIG_HOME = path.join(root, 'config');
  variables.XDG_CACHE_HOME = path.join(root, 'cache');
  variables.CLAUDE_CONFIG_DIR = path.join(root, 'claude');
  delete variables.ZAMBIL_REPO;

  return () => removeFolder(root);
}

/**
 * Vitest global setup; runs once before the workers start, so every worker
 * inherits the variables; the returned function is the teardown.
 */
export function setup(): () => void {
  return isolateTestHome();
}
