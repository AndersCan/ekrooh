/** Names a built `.d.mts` exports, read from its source. For `a as b` in an export list the exported name is `b`. */
export function declExportNames(source: string): Set<string> {
  const names = new Set<string>();
  for (const declaration of source.matchAll(
    /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:function|const|let|var|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/gm,
  )) {
    names.add(declaration[1]);
  }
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
