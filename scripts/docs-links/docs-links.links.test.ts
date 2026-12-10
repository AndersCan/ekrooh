import { expect, it } from 'vite-plus/test';

// The script is plain JS; a non-literal dynamic import keeps tsc from asking for declarations.
const moduleUrl = new URL('./docs-links.mjs', import.meta.url).href;
const { localLinkTargets } = await import(moduleUrl);

it('keeps a relative link that carries a #fragment, without the fragment', () => {
  const page = '[anchor](./no-such-page.md#intro) and [deep](../a/b.mdx#top)';
  expect(localLinkTargets(page)).toEqual(['./no-such-page.md', '../a/b.mdx']);
});

it('skips a protocol-relative link like one with a scheme', () => {
  const page = '[proto](//github.com/acme/web-app/blob/main/README.md)';
  expect(localLinkTargets(page)).toEqual([]);
});
