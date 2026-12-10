import { expect, it } from 'vite-plus/test';

// The script is plain JS; a non-literal dynamic import keeps tsc from asking for declarations.
const moduleUrl = new URL('./lockfile-without.mjs', import.meta.url).href;
const { lockfileWithout } = await import(moduleUrl);

const lock = {
  lockfileVersion: 3,
  packages: {
    '': { workspaces: ['web', 'docs'], dependencies: { shared: '1' } },
    web: { dependencies: { lit: '1' } },
    docs: { dependencies: { site: '1', shared: '1' } },
    'node_modules/web': { resolved: 'web', link: true },
    'node_modules/docs': { resolved: 'docs', link: true },
    'node_modules/shared': { version: '1' },
    'node_modules/lit': { version: '1', dependencies: { tiny: '2' } },
    'node_modules/tiny': { version: '1' },
    'node_modules/lit/node_modules/tiny': { version: '2' },
    'node_modules/site': { version: '1', dependencies: { svg: '1' } },
    'node_modules/svg': { version: '1', optionalDependencies: { gone: '1' } },
    'docs/node_modules/only-docs': { version: '1' },
  },
};

it('keeps what the root and other workspaces reach, drops what only the left-out one needs', () => {
  const pruned = lockfileWithout(lock, { without: 'docs' });
  expect(Object.keys(pruned.packages).sort()).toEqual([
    '',
    'node_modules/lit',
    'node_modules/lit/node_modules/tiny',
    'node_modules/shared',
    'web',
  ]);
});

it('keeps the left-out workspace when another one is left out instead', () => {
  const pruned = lockfileWithout(lock, { without: 'web' });
  expect(Object.keys(pruned.packages).sort()).toEqual([
    '',
    'docs',
    'node_modules/shared',
    'node_modules/site',
    'node_modules/svg',
  ]);
});
