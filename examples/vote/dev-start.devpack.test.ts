import fs from 'node:fs';
import { expect, test } from 'vite-plus/test';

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
