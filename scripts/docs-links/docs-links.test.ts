import { expect, it } from 'vite-plus/test';
import { localLinkTargets } from './docs-links.ts';

it('keeps relative .md and .mdx links and skips links with a scheme', () => {
  const page = [
    '[guide](./guide.md)',
    '[deep](../a/b.mdx)',
    '[readme](https://github.com/acme/web-app/blob/main/README.md)',
    '[upper](HTTPS://example.org/x.md)',
    '[mail](mailto:team@example.org.md)',
  ].join('\n');
  expect(localLinkTargets(page)).toEqual(['./guide.md', '../a/b.mdx']);
});
