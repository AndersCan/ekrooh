import { expect, it } from 'vite-plus/test';

// The script is plain JS; a non-literal dynamic import keeps tsc from asking for declarations.
const moduleUrl = new URL('./docs-links.mjs', import.meta.url).href;
const { localLinkTargets } = await import(moduleUrl);

it('keeps a link that has a title or a query after the target', () => {
  const page = [
    '[a](./missing.md "Title")',
    "[b](./missing.mdx 'Title')",
    '[c](./missing.md (Title))',
    '[d](./missing.md?v=2)',
    '[e](./missing.md#intro "Title")',
  ].join('\n');
  expect(localLinkTargets(page)).toEqual([
    './missing.md',
    './missing.mdx',
    './missing.md',
    './missing.md',
    './missing.md',
  ]);
});
