/**
 * Run: node --test .github/scripts/starter-android-reload.test.mjs
 * Source checks on the Android reload script: the saved-vote clear runs only when
 * the app is installed, and no catch-all swallows a failed clear.
 */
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

test('the install check asks pm for the exact package name', () => {
  assert.match(
    source,
    /function installed\(\) \{\s*return adb\('shell', 'pm', 'list', 'packages', PKG\)\s*\.split\(\/\\s\+\/\)\s*\.includes\(`package:\$\{PKG\}`\);\s*\}/,
  );
});

test('a fresh emulator logs that there is nothing to clear and clears nothing', () => {
  assert.match(
    source,
    /\} else \{\s*console\.log\(`\$\{PKG\} is not installed: no saved votes to clear`\);\s*\}/,
  );
});

test('a failed clear is not swallowed by a catch-all', () => {
  const start = source.indexOf("adb('shell', 'pm', 'clear', PKG)");
  assert.notEqual(start, -1, 'pm clear call exists');
  const before = source.slice(Math.max(0, start - 200), start);
  assert.doesNotMatch(before, /try \{/);
});
