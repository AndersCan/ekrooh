// Run: node --test .github/scripts/starter-android-reload.test.mjs
// Source checks on the Android reload script: the saved-vote clear runs only when
// the app is installed, and no catch-all swallows a failed clear.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const source = fs.readFileSync(
  new URL('./starter-android-reload.mjs', import.meta.url),
  'utf8',
);

test('the saved-vote clear runs only when the app is installed', () => {
  assert.match(source, /function installed\(\)/);
  assert.match(
    source,
    /if \(installed\(\)\) \{\s*adb\('shell', 'pm', 'clear', PKG\);\s*\}/,
  );
});

test('a failed clear is not swallowed by a catch-all', () => {
  const start = source.indexOf("adb('shell', 'pm', 'clear', PKG)");
  assert.notEqual(start, -1, 'pm clear call exists');
  const before = source.slice(Math.max(0, start - 200), start);
  assert.doesNotMatch(before, /try \{/);
});
