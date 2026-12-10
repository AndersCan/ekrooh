import { expect, test } from 'vite-plus/test';
import fs from 'node:fs';

const source = fs.readFileSync(
  new URL('./scripts/dev.mjs', import.meta.url),
  'utf8',
);

test('the dev server listens only after the first Android pack is done', () => {
  const firstPack = source.indexOf('await firstPack;');
  const listen = source.indexOf('await server.listen();');
  expect({ waits: firstPack !== -1, beforeListen: firstPack < listen }).toEqual(
    { waits: true, beforeListen: true },
  );
});

test('the first build settles the wait on failure too, after the success branch', () => {
  const settlesLast = /\);\n\s*firstBuildDone\(packChain\);\n\s*\}\);/.test(
    source,
  );
  expect({ settlesLast }).toEqual({ settlesLast: true });
});
