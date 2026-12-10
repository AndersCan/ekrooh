import { expect, test } from 'vite-plus/test';
import { submitJoin } from './join-wait';

test('a good join keeps text typed while the join was in flight', async () => {
  const input = { value: 'a'.repeat(32) };
  const done = submitJoin(input, async () => {
    input.value = 'b'.repeat(32);
    return true;
  });
  await done;
  expect(input.value).toBe('b'.repeat(32));
});
