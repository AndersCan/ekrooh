import { expect, test } from 'vite-plus/test';
import { submitJoin } from './join-wait';

test('a good join keeps text typed while the join was in flight', async () => {
  const input = { value: 'a'.repeat(32) };
  const done = submitJoin(input, () => {
    input.value = 'b'.repeat(32);
    return Promise.resolve(true);
  });
  await done;
  expect(input.value).toBe('b'.repeat(32));
});

test('a failed join keeps the code to fix', async () => {
  const input = { value: 'a'.repeat(32) };
  await submitJoin(input, () => Promise.resolve(false));
  expect(input.value).toBe('a'.repeat(32));
});

test('a good join with the input unchanged clears the box', async () => {
  const input = { value: 'a'.repeat(32) };
  await submitJoin(input, () => Promise.resolve(true));
  expect(input.value).toBe('');
});
