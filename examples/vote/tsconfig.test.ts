import { expect, test } from 'vite-plus/test';
import fs from 'node:fs';

test('the starter typecheck leaves out test files, which import vite-plus', () => {
  const config = JSON.parse(
    fs.readFileSync(new URL('./tsconfig.json', import.meta.url), 'utf8'),
  );
  expect(config.exclude).toEqual(['src/**/*.test.ts']);
});
