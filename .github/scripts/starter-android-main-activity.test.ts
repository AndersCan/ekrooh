/**
 * Run: node --test .github/scripts/starter-android-main-activity.test.ts
 * Source-order checks on the Android debug Activity: the reload race is fixed
 * by ordering (bundle before first start, port open before the dev page loads,
 * old port closed before the restart). No Android test seam exists for it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(
  new URL(
    '../../examples/vote/android/app/src/main/java/com/example/vote/MainActivity.kt',
    import.meta.url,
  ),
  'utf8',
);

// Body of a Kotlin `fun name(` up to the next top-level member.
function body(name: string): string {
  const start = source.indexOf(`fun ${name}(`);
  assert.notEqual(start, -1, `missing fun ${name}`);
  const next = source.indexOf('\n    private fun ', start + 1);
  const next2 = source.indexOf('\n    /**', start + 1);
  const ends = [next, next2].filter((i) => i > start);
  return source.slice(start, Math.min(...ends));
}

const devPageLoads = /webView\.loadUrl\(".*\/\?backend=\$DEV_BACKEND_PORT"\)/;

test('the first dev start gets its bundle before the backend starts', () => {
  const onCreate = body('onCreate');
  const fetch = onCreate.indexOf('fetchDevBundle(null)');
  const start = onCreate.indexOf('startDev(bundle)');
  assert.ok(fetch !== -1 && start !== -1, 'onCreate fetches then starts');
  assert.ok(fetch < start);
  assert.match(body('startDev'), /startWorklet\(devArgv, first\?\.bytes\)/);
  assert.match(body('startDev'), /watchDevBundle\(first\?\.etag\)/);
});

test('the dev page is loaded again once the backend port answers', () => {
  const load = body('loadDevPageWhenUp');
  assert.ok(load.indexOf('waitPort(true') < load.search(devPageLoads));
  // The start loads a real page at once (attach needs one); the helper reloads it.
  const start = body('startDev');
  assert.match(start, devPageLoads);
  assert.ok(start.search(devPageLoads) < start.indexOf('loadDevPageWhenUp'));
  // No other place loads the dev page directly.
  const withoutHelper = source
    .replace(body('loadDevPageWhenUp'), '')
    .replace(body('startDev'), '');
  assert.doesNotMatch(withoutHelper, devPageLoads);
});

test('a timed-out port wait is logged, not silent', () => {
  assert.match(body('loadDevPageWhenUp'), /Log\.e\(/);
  assert.match(body('onCreate'), /Log\.w\(.*Dev bundle not fetched/);
});

test('the restart waits for the old port to close and keeps the ETag until then', () => {
  const watch = body('watchDevBundle');
  const closed = watch.indexOf('waitPort(false, 3)');
  const etag = watch.indexOf('etag = next.etag');
  const restart = watch.indexOf('startWorklet(devArgv, next.bytes)');
  assert.ok(closed !== -1 && etag !== -1 && restart !== -1);
  assert.ok(closed < etag && etag < restart);
  assert.match(watch, /continue\n\s+}\s*\n\s*etag = next\.etag/);
});

test('saved votes live where the OS does not clear them, and move over from cacheDir once', () => {
  const onCreate = body('onCreate');
  assert.match(onCreate, /storageDir = File\(noBackupFilesDir, "bare"\)/);
  assert.match(
    onCreate,
    /legacyStorage\.copyRecursively\(storageDir, overwrite = true\)\s*\n\s*legacyStorage\.deleteRecursively\(\)/,
  );
});
