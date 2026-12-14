import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { processEnv } from './env';
import { setup } from './isolate-test-home';

const KEYS = [
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'CLAUDE_CONFIG_DIR',
  'ZAMBIL_REPO',
] as const;

describe('setup and teardown with a real temp folder', () => {
  it('points the config folders into a real temp root and removes it on teardown', () => {
    const saved = KEYS.map((key) => [key, processEnv[key]] as const);
    try {
      processEnv.ZAMBIL_REPO = '/repos/zambil';
      const teardown = setup();

      const root = path.dirname(processEnv.XDG_CONFIG_HOME ?? '');
      expect(root.startsWith(os.tmpdir())).toBe(true);
      expect(fs.existsSync(root)).toBe(true);
      expect([
        processEnv.XDG_CONFIG_HOME,
        processEnv.XDG_CACHE_HOME,
        processEnv.CLAUDE_CONFIG_DIR,
        processEnv.ZAMBIL_REPO,
      ]).toEqual([
        path.join(root, 'config'),
        path.join(root, 'cache'),
        path.join(root, 'claude'),
        undefined,
      ]);

      teardown();
      expect(fs.existsSync(root)).toBe(false);
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete processEnv[key];
        else processEnv[key] = value;
      }
    }
  });
});
