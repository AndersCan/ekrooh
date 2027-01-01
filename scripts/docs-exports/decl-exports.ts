import { inlineExports, stripComments } from '../api-snapshot.ts';

/** Names a built `.d.mts` exports, read from its source. For `a as b` in an export list the exported name is `b`. */
export function declExportNames(source: string): Set<string> {
  const inline = inlineExports(stripComments(source));
  const names = new Set(inline.flatMap((statement) => statement.names));
  // `export default` makes `default` a name a default import can bind to.
  if (/^export\s+default\b/m.test(source)) names.add('default');
  for (const exportList of source.matchAll(
    /export\s+(?:type\s*)?\{([^}]+)\}/g,
  )) {
    for (const specifier of exportList[1].split(',')) {
      const parts = specifier
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/);
      const name = (parts[parts.length - 1] ?? '').trim();
      if (name) names.add(name);
    }
  }
  return names;
}
