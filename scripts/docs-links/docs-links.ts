/**
 * The `.md` and `.mdx` link targets in a docs page that point at a local
 * file, without any `?query`, `#fragment` or link title. A target with a scheme (`https:`, `mailto:`)
 * or a protocol-relative one (`//host/...`) is not a local file.
 */
export function localLinkTargets(source: string): string[] {
  const targets: string[] = [];
  // A `?query` or `#fragment` may follow the target, then a "title", 'title' or (title).
  const link =
    /\]\(\s*([^)#?\s]+\.mdx?)(?:[?#][^)\s]*)?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
  for (const match of source.matchAll(link)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    if (target.startsWith('//')) continue;
    targets.push(target);
  }
  return targets;
}
