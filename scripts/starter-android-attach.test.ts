import { describe, expect, it } from 'vite-plus/test';

// The attach try of the Android reload check, driven with stub Playwright
// objects. The module is plain JS; a non-literal import keeps tsc quiet.
const modUrl = new URL(
  '../.github/scripts/starter-android-attach.mjs',
  import.meta.url,
).href;
const { attachTry, reopenCheck } = await import(modUrl);

const never = () => new Promise(() => {});

function stub(webView: () => Promise<unknown>, page: () => Promise<unknown>) {
  const resets: unknown[] = [];
  const device = { webView, close: async () => {} };
  const android = { devices: async () => [device] };
  return {
    resets,
    run: () =>
      attachTry({
        android,
        pkg: 'p',
        attemptMs: 30,
        resetAttach: async (d: unknown) => {
          resets.push(d);
          return '';
        },
      }),
    page,
    device,
    webViewObj: { page },
  };
}

describe('attachTry', () => {
  it('returns the page', async () => {
    const s = stub(
      async () => s.webViewObj,
      async () => 'PAGE',
    );
    expect(await s.run()).toEqual({ page: 'PAGE' });
    expect(s.resets).toEqual([]);
  });

  it('retries without restarting the app while the socket is not listed', async () => {
    const s = stub(never, async () => 'PAGE');
    const got = await s.run();
    expect(got.page).toBeUndefined();
    expect(got.error).toMatch(/no answer/);
    expect(s.resets).toEqual([]);
  });

  it('restarts the app when page() hangs', async () => {
    const s = stub(async () => s.webViewObj, never);
    const got = await s.run();
    expect(got.error).toMatch(/no answer/);
    expect(got.error).not.toMatch(/restart failed/);
    expect(s.resets).toEqual([s.device]);
  });

  it('keeps the restart failure in the error', async () => {
    const got = await attachTry({
      android: {
        devices: async () => [{ webView: async () => ({ page: never }) }],
      },
      pkg: 'p',
      attemptMs: 30,
      resetAttach: async () => 'adb: device offline',
    });
    expect(got.error).toBe(
      'no answer in 30 ms; restart failed: adb: device offline',
    );
  });

  it('reports a missing device and a hung devices() without restarting', async () => {
    const resets: unknown[] = [];
    const resetAttach = async (d: unknown) => {
      resets.push(d);
      return '';
    };
    expect(
      await attachTry({
        android: { devices: async () => [] },
        pkg: 'p',
        attemptMs: 30,
        resetAttach,
      }),
    ).toEqual({ error: 'Playwright sees no device' });
    const hung = await attachTry({
      android: { devices: never },
      pkg: 'p',
      attemptMs: 30,
      resetAttach,
    });
    expect(hung.error).toMatch(/no answer/);
    expect(resets).toEqual([]);
  });
});

describe('reopenCheck', () => {
  const dev = { id: 'emulator-5554' };
  function run(over: Record<string, unknown>) {
    const calls: string[] = [];
    const options = {
      android: { devices: () => Promise.resolve([dev]) },
      attemptMs: 30,
      resetAttach: () => {
        calls.push('reset');
        return Promise.resolve('');
      },
      attach: () => {
        calls.push('attach');
        return Promise.resolve(true);
      },
      restored: () => {
        calls.push('restored');
        return Promise.resolve(true);
      },
      ...over,
    };
    return { calls, got: reopenCheck(options) };
  }

  it('passes when the reopened page shows Tea [3]', async () => {
    const { calls, got } = run({});
    expect(await got).toEqual({ ok: true });
    expect(calls).toEqual(['reset', 'attach', 'restored']);
  });

  it('fails without a device and touches nothing', async () => {
    const { calls, got } = run({
      android: { devices: () => Promise.resolve([]) },
    });
    expect(await got).toEqual({
      ok: false,
      reason: 'Playwright sees no device',
    });
    expect(calls).toEqual([]);
  });

  it('fails on a hung devices() and touches nothing', async () => {
    const { calls, got } = run({ android: { devices: () => never() } });
    expect((await got).ok).toBe(false);
    expect((await got).reason).toMatch(/no answer/);
    expect(calls).toEqual([]);
  });

  it('stops at a failed restart, without attaching', async () => {
    const { calls, got } = run({
      resetAttach: () => {
        calls.push('reset');
        return Promise.resolve('adb: device offline');
      },
    });
    expect(await got).toEqual({ ok: false, reason: 'adb: device offline' });
    expect(calls).toEqual(['reset']);
  });

  it('fails when the app does not attach again, without the page check', async () => {
    const { calls, got } = run({
      attach: () => {
        calls.push('attach');
        return Promise.resolve(false);
      },
    });
    expect(await got).toEqual({ ok: false, reason: 'attach failed' });
    expect(calls).toEqual(['reset', 'attach']);
  });

  it('fails when Tea [3] is not on the reopened page', async () => {
    const { got } = run({ restored: () => Promise.resolve(false) });
    expect(await got).toEqual({
      ok: false,
      reason: 'Tea [3] not on the reopened page',
    });
  });
});
