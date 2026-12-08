import assert from 'node:assert/strict';
import { attachTry } from './starter-android-attach.mjs';
import { test } from 'node:test';

/**
 * A fake Playwright android handle whose WebView page() settles after
 * `pageDelay` ms (null: never settles).
 */
function fakeAndroid(pageDelay) {
  function page() {
    if (pageDelay === null) return new Promise(() => {});
    return new Promise((resolve) =>
      setTimeout(() => resolve('PAGE'), pageDelay),
    );
  }
  const device = {
    webView: () => Promise.resolve({ page }),
    close: () => Promise.resolve(),
  };
  return { devices: () => Promise.resolve([device]) };
}

function countingReset() {
  const calls = { count: 0 };
  function resetAttach() {
    calls.count += 1;
    return Promise.resolve('');
  }
  return { calls, resetAttach };
}

test('page() slower than attemptMs still attaches when pageMs allows it', async () => {
  const { calls, resetAttach } = countingReset();
  const got = await attachTry({
    android: fakeAndroid(60),
    pkg: 'com.example.vote',
    attemptMs: 10,
    pageMs: 500,
    resetAttach,
  });
  assert.equal(got.page, 'PAGE');
  assert.equal(calls.count, 0);
});

test('page() slower than pageMs restarts the app and reports the timeout', async () => {
  const { calls, resetAttach } = countingReset();
  const got = await attachTry({
    android: fakeAndroid(null),
    pkg: 'com.example.vote',
    attemptMs: 10,
    pageMs: 30,
    resetAttach,
  });
  assert.equal(got.page, undefined);
  assert.equal(got.error, 'no answer in 30 ms');
  assert.equal(calls.count, 1);
});

test('without pageMs, page() keeps the attemptMs limit', async () => {
  const { resetAttach } = countingReset();
  const got = await attachTry({
    android: fakeAndroid(null),
    pkg: 'com.example.vote',
    attemptMs: 20,
    resetAttach,
  });
  assert.equal(got.error, 'no answer in 20 ms');
});
