import { expect, it } from 'vite-plus/test';

// The script is plain JS; a non-literal dynamic import keeps tsc from asking for declarations.
const moduleUrl = new URL('./docs-links.mjs', import.meta.url).href;
const { localLinkTargets } = await import(moduleUrl);

it('keeps a link whose title is followed by whitespace before the closing paren', () => {
  const page = [
    '[a](./missing.md "Title" )',
    "[b](./missing.md 'Title'  )",
    '[c](./missing.md (Title) )',
  ].join('\n');
  expect(localLinkTargets(page)).toEqual([
    './missing.md',
    './missing.md',
    './missing.md',
  ]);
});

it('keeps a link whose target is preceded by whitespace after the opening paren', () => {
  const page = ['[a]( ./missing.md)', '[b](  ./missing.mdx "Title")'].join(
    '\n',
  );
  expect(localLinkTargets(page)).toEqual(['./missing.md', './missing.mdx']);
});
