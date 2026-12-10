import { expect, test } from 'vite-plus/test';
import fs from 'node:fs';

const source = fs.readFileSync(
  new URL('./scripts/dev.mjs', import.meta.url),
  'utf8',
);

test('the dev server listens only after the first Android pack is done', () => {
  const waits = source.includes('void firstPack.then(startPage);');
  const listenInStart =
    source.indexOf('async function startPage') <
    source.indexOf('await server.listen();');
  expect({ waits, listenInStart }).toEqual({
    waits: true,
    listenInStart: true,
  });
});

test('the first build settles the wait on failure too, after the success branch', () => {
  const settlesLast =
    /\);\n\s*firstBuildDone\(packChain\);\n\s*startPageOnce\(\);\n\s*\}\);/.test(
      source,
    );
  expect({ settlesLast }).toEqual({ settlesLast: true });
});
