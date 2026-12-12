import { expect, test } from 'vite-plus/test';
import fs from 'node:fs';

const source = fs.readFileSync(
  new URL('./scripts/dev.mjs', import.meta.url),
  'utf8',
);

test('shutdown tolerates the dev server not existing yet', () => {
  const body = source.slice(source.indexOf('async function shutdown'));
  const closesOptionally = body.includes('await server?.close();');
  const closesUnguarded = /await server\.close\(\);/.test(body);
  expect({ closesOptionally, closesUnguarded }).toEqual({
    closesOptionally: true,
    closesUnguarded: false,
  });
});
