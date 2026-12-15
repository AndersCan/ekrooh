import { expect, test } from '@playwright/test';

test('health plugin checks pass in mock runtime', async ({ page }) => {
  await page.goto('/');

  await expect(
    page.getByRole('heading', { name: 'Plugin Health Checks' }),
  ).toBeVisible();
  await expect(page.getByTestId('discovery-summary')).toHaveText(
    'Discovery v1: 5 plugin(s) — core.health, core.discovery, core.permissions, vendor.media, core.logs',
    { timeout: 10_000 },
  );
  for (const name of [
    'Ping',
    'Payload Echo',
    'Roundtrip',
    'Storage permission',
    'Pick image',
    'Capture image',
  ]) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }

  await page.getByRole('button', { name: 'Ping' }).click();
  await expect(page.getByText(/PING ok:/)).toBeVisible();

  await page.getByRole('button', { name: 'Payload Echo' }).click();
  await expect(page.getByText(/PAYLOAD ok: sample \(13 bytes\)/)).toBeVisible();

  await page.getByRole('button', { name: 'Roundtrip' }).click();
  await expect(page.getByText(/ROUNDTRIP ok: true/)).toBeVisible();

  await page.getByRole('button', { name: 'Storage permission' }).click();
  await expect(
    page.getByText(/Storage permission: storage=granted/),
  ).toBeVisible();
});
