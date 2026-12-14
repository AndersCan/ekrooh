import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { processEnv } from './env';
import { isolateTestHome } from './isolate-test-home';

const KEYS = [
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'CLAUDE_CONFIG_DIR',
  'ZAMBIL_REPO',
] as const;

describe('isolateTestHome', () => {
  it('sets the three config variables under the fake root and drops ZAMBIL_REPO', () => {
    const variables: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      ZAMBIL_REPO: '/repos/zambil',
    };
    isolateTestHome({
      variables,
      makeTempFolder: () => '/fake/root',
      removeFolder: () => {},
    });
    expect(variables).toEqual({
      PATH: '/usr/bin',
      XDG_CONFIG_HOME: path.join('/fake/root', 'config'),
      XDG_CACHE_HOME: path.join('/fake/root', 'cache'),
      CLAUDE_CONFIG_DIR: path.join('/fake/root', 'claude'),
    });
  });

  it('returns a teardown that removes the root, and only when called', () => {
    const removed: string[] = [];
    const teardown = isolateTestHome({
      variables: {},
      makeTempFolder: () => '/fake/root',
      removeFolder: (folder) => removed.push(folder),
    });
    expect(removed).toEqual([]);
    teardown();
    expect(removed).toEqual(['/fake/root']);
  });

  it('writes to process.env when no variables are given', () => {
    const saved = KEYS.map((key) => [key, processEnv[key]] as const);
    try {
      isolateTestHome({
        makeTempFolder: () => '/fake/root',
        removeFolder: () => {},
      });
      const picked = KEYS.map((key) => processEnv[key]);
      expect(picked).toEqual([
        path.join('/fake/root', 'config'),
        path.join('/fake/root', 'cache'),
        path.join('/fake/root', 'claude'),
        undefined,
      ]);
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete processEnv[key];
        else processEnv[key] = value;
      }
    }
  });
});
