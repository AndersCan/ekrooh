import { expect, it } from 'vite-plus/test';
import { localLinkTargets } from './docs-links.ts';

it('keeps a relative link that carries a #fragment, without the fragment', () => {
  const page = '[anchor](./no-such-page.md#intro) and [deep](../a/b.mdx#top)';
  expect(localLinkTargets(page)).toEqual(['./no-such-page.md', '../a/b.mdx']);
});

it('skips a protocol-relative link like one with a scheme', () => {
  const page = '[proto](//github.com/acme/web-app/blob/main/README.md)';
  expect(localLinkTargets(page)).toEqual([]);
});
