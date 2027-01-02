#!/usr/bin/env node
/**
 * Type-level public API snapshot of `@ekrooh/bare` (the JS exported surface in
 * `vision.md`'s stability contract).
 *
 * `contract.test.ts` freezes the exported value names; this freezes the types
 * and signatures: the built declaration files (`dist/*.d.mts`, emitted by
 * `vp pack`) are normalized and compared against the committed
 * `api/public-api.d.mts.snap`. Any change to a public type, signature, or a
 * type it references fails the contract test until the snapshot is
 * regenerated and the diff is reviewed as a stability-boundary change.
 *
 * Normalization keeps the snapshot about the surface, not the build:
 * - comments are dropped (JSDoc edits are not API changes);
 * - chunk hashes are dropped (`index-Do-kTNXw.d.mts` -> `index-<chunk>.d.mts`);
 * - the bundler's minified cross-chunk aliases are resolved: an import
 *   `{ $ as PluginManifest }` is rewritten to the name the chunk really exports
 *   under `$`, and a shared chunk's `export { PluginManifest as $ }` drops `$`.
 *   Entry-file export lists are kept as written (a public rename shows);
 * - indentation and blank lines are dropped.
 *
 * Usage (from the repo root, after building the package):
 *   npm run build:pkg && node scripts/api-snapshot.ts --update   # regenerate
 *   node scripts/api-snapshot.ts --check                         # diff only
 *   node scripts/api-snapshot.ts --dist <dir> [--out <file>]     # other build
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const SNAPSHOT_PATH = path.join(ROOT, 'api', 'public-api.d.mts.snap');
export const UPDATE_COMMAND =
  'npm run build:pkg && node scripts/api-snapshot.ts --update';

/** Drops `//` and `/* *\/` comments, leaving string and template literals
 * (string literal types such as `'core.health'`) untouched. */
export function stripComments(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < n && source[j] !== c) {
        if (source[j] === '\\') j++;
        j++;
      }
      out += source.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Basenames (no extension) of the `exports` entry files: everything else in
 * `dist/` is a shared chunk whose name carries a content hash. */
function entryNames(): Set<string> {
  const packageExports = Object.values(
    JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
      .exports,
  );
  const entryPaths = packageExports.filter(
    (v): v is string => typeof v === 'string' && v.startsWith('./dist/'),
  );
  return new Set(entryPaths.map((v) => path.basename(v).replace(/\.mjs$/, '')));
}

/** `index-Do-kTNXw.d.mts` / `./index-Do-kTNXw.mjs` -> `index-<chunk>...`. */
function normalizeChunkName(name: string): string {
  const m = /^(.*\/)?([^/]+?)(\.d\.mts|\.mjs)$/.exec(name);
  if (!m || entryNames().has(m[2])) return name;
  return `${m[1] ?? ''}${m[2].replace(/-[A-Za-z0-9_-]{8}$/, '-<chunk>')}${m[3]}`;
}

interface Specifier {
  type: string;
  local: string;
  exported: string;
}

/** `{ a as b, type c }` -> `[{ type: '', local: 'a', exported: 'b' }, ...]`. */
function parseSpecifiers(list: string): Specifier[] {
  return list
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^(type\s+)?(\S+)(?:\s+as\s+(\S+))?$/.exec(s);
      if (!m) throw new Error(`api-snapshot: cannot parse specifier '${s}'`);
      return { type: m[1] ? 'type ' : '', local: m[2], exported: m[3] ?? m[2] };
    });
}

function printSpecifiers(specs: Specifier[]): string {
  return specs
    .map(({ type, local, exported }) =>
      local === exported ? `${type}${local}` : `${type}${local} as ${exported}`,
    )
    .sort()
    .join(', ');
}

function printNames(names: string[]): string {
  return printSpecifiers(
    names.map((name) => ({ type: '', local: name, exported: name })),
  );
}

const IMPORT_RE =
  /import\s*(type\s*)?\{([^}]*)\}\s*from\s*(["'])(\.\/[^"']+)\3;?/g;
const LOCAL_EXPORT_RE = /export\s*(type\s*)?\{([^}]*)\}(?!\s*from);?/g;
/**
 * Newer bundler output declares shared-chunk exports in place
 * (`export declare const X`, `export type X = ...`) with no export list.
 * Matched on `topLevelText`, so a namespace member never matches.
 */
const INLINE_EXPORT_RE =
  /(?<![\p{ID_Continue}$.])export\s+(?=(?:declare\s+)?(?:abstract\s+)?(const\s+enum|enum|type|interface|const|let|var|function|class|namespace|module)\s+([\p{ID_Start}_$][\p{ID_Continue}$]*))/gu;
/**
 * Where a `const`/`let`/`var` statement ends: `;`, or a line starting the next
 * statement. `type`, `module` and the like are also legal names, so one that
 * is followed by `:`, `=`, `,`, `;` or the end is a declarator, not a start.
 * `$` and non-ASCII letters continue a name, so `type$` is no keyword.
 */
const STATEMENT_END_RE =
  /;|\n\s*(?:(?:export|import|const|enum|interface|let|var|function|class)(?![\p{ID_Continue}$])|(?:declare|abstract|type|namespace|module)(?![\p{ID_Continue}$])(?!\s*(?:[:=,;]|$)))/u;
const CLOSERS: Record<string, string> = {
  '{': '}',
  '(': ')',
  '[': ']',
  '<': '>',
};

/**
 * `text` (comments already dropped) with everything inside brackets and string
 * literals replaced by spaces. Offsets stay the same, so a match here points at
 * the same place in `text`.
 */
function topLevelText(text: string): string {
  const open: string[] = [];
  let quote = '';
  let out = '';
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote !== '') {
      out += ' ';
      if (char === '\\') {
        out += ' ';
        index++;
      } else if (char === quote) {
        quote = '';
      }
      continue;
    }
    /**
     * The `>` of an arrow (`=>`) closes nothing, and a `<` left open by a shift
     * (`1 << 2`) ends with the bracket around it.
     */
    const isArrow = char === '>' && text[index - 1] === '=';
    const closes =
      char === '>'
        ? !isArrow && open.at(-1) === '>'
        : '})]'.includes(char) && open.includes(char);
    if (closes) open.length = open.lastIndexOf(char);
    out += open.length === 0 && !`'"\``.includes(char) ? char : ' ';
    if (char in CLOSERS) open.push(CLOSERS[char]);
    else if (`'"\``.includes(char)) quote = char;
  }
  return out;
}

interface InlineExport {
  /** Offsets of the `export ` keyword. */
  start: number;
  end: number;
  names: string[];
  /** True for `type` and `interface`, which an export list marks `type`. */
  typeOnly: boolean;
}

/** The top-level `export declare ...` statements, with every name each declares. */
export function inlineExports(text: string): InlineExport[] {
  const topLevel = topLevelText(text);
  return [...topLevel.matchAll(INLINE_EXPORT_RE)].map((match) => {
    const [keyword, kind, name] = match;
    const start = match.index;
    const end = start + keyword.length;
    if (!['const', 'let', 'var'].includes(kind)) {
      const typeOnly = kind === 'type' || kind === 'interface';
      return { start, end, names: [name], typeOnly };
    }
    const rest = topLevel.slice(topLevel.indexOf(kind, end) + kind.length);
    const [declarators] = rest.split(STATEMENT_END_RE, 1);
    const names = declarators
      .split(',')
      .flatMap(
        (part) =>
          /^\s*([\p{ID_Start}_$][\p{ID_Continue}$]*)/u.exec(part)?.[1] ?? [],
      );
    return { start, end, names, typeOnly: false };
  });
}

/** The top-level `export { ... }` lists. A list inside a namespace is that namespace's own. */
function exportLists(text: string): RegExpExecArray[] {
  const topLevel = topLevelText(text);
  return [...text.matchAll(LOCAL_EXPORT_RE)].filter(
    (match) => topLevel[match.index] === 'e',
  );
}

/** A chunk's export map: exported (minified) name -> the declared name. */
export function chunkExportMap(source: string): Map<string, string> {
  const map = new Map();
  const text = stripComments(source);
  for (const match of exportLists(text)) {
    for (const spec of parseSpecifiers(match[2])) {
      map.set(spec.exported, spec.local);
    }
  }
  for (const name of inlineExports(text).flatMap(({ names }) => names)) {
    map.set(name, name);
  }
  return map;
}

interface NormalizeDeclarationOptions {
  /** An `exports` entry file (its export list is kept verbatim). */
  isEntry?: boolean;
  /** Chunk specifier (`./index-HASH.mjs`) -> that chunk's export map. */
  chunkExports?: Map<string, Map<string, string>>;
}

/**
 * A shared chunk's exports as one trailing `export type { ... }` and one
 * `export { ... }`, each name once: in-place exports (`export declare ...`)
 * lose the keyword, and minified aliases are dropped. So the snapshot does not
 * depend on which bundler style emitted the chunk. A name exported both as a
 * type and as a value is listed as a value.
 */
function gatherChunkExports(text: string): string {
  const inline = inlineExports(text);
  const lists = exportLists(text);
  const values = new Set<string>();
  const types = new Set<string>();
  for (const { names, typeOnly } of inline) {
    for (const name of names) (typeOnly ? types : values).add(name);
  }
  for (const [, typeOnly, names] of lists) {
    for (const { type, local } of parseSpecifiers(names)) {
      (typeOnly || type ? types : values).add(local);
    }
  }
  const cuts = [
    ...inline,
    ...lists.map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
    })),
  ].sort((left, right) => left.start - right.start);
  let body = '';
  let from = 0;
  for (const { start, end } of cuts) {
    body += text.slice(from, start);
    from = end;
  }
  body += text.slice(from);
  const typeNames = [...types].filter((name) => !values.has(name));
  const typeList = printNames(typeNames);
  const valueList = printNames([...values]);
  if (typeList !== '') body += `\nexport type { ${typeList} };`;
  if (valueList !== '') body += `\nexport { ${valueList} };`;
  return body;
}

/**
 * One normalized declaration file.
 *
 * `chunkExports` maps a chunk specifier (`./index-HASH.mjs`) to that chunk's
 * export map. An import binding `{ $ as PluginManifest }` is resolved through
 * it to the declared name it really binds (`PluginManifest`), so a build that
 * binds a different type under the same local name changes the snapshot. A
 * shared chunk's own export list drops its minified aliases (they are the
 * bundler's, not the API's); an entry file's export list is kept verbatim, so
 * renaming a public export (`PluginBus as PB`) is a visible change.
 */
export function normalizeDeclaration(
  source: string,
  options: NormalizeDeclarationOptions = {},
): string {
  const isEntry = options.isEntry ?? true;
  const chunkExports: Map<string, Map<string, string>> = options.chunkExports ??
  new Map();
  let text = stripComments(source);
  text = text.replace(IMPORT_RE, (_m, type, names, _q, from) => {
    const exportsOf = chunkExports.get(from);
    const specs = parseSpecifiers(names).map((spec) => {
      if (!exportsOf) return spec;
      const declared = exportsOf.get(spec.local);
      if (declared === undefined) {
        throw new Error(
          `api-snapshot: '${spec.local}' is not exported by ${from}`,
        );
      }
      return { ...spec, local: declared };
    });
    return `import ${type ?? ''}{ ${printSpecifiers(specs)} } from "${normalizeChunkName(from)}";`;
  });
  if (isEntry) {
    text = text.replace(LOCAL_EXPORT_RE, (_m, type = '', names) => {
      const list = printSpecifiers(parseSpecifiers(names));
      return `export ${type}{ ${list} };`;
    });
  } else {
    text = gatherChunkExports(text);
  }
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n');
}

/** The full normalized snapshot for a built `dist/` directory. */
export function buildApiSnapshot(
  distDir: string = path.join(ROOT, 'dist'),
): string {
  if (!fs.existsSync(distDir)) {
    throw new Error(`no build at ${distDir}; run \`npm run build:pkg\` first`);
  }
  const raw = fs
    .readdirSync(distDir)
    .filter((name) => name.endsWith('.d.mts'))
    .map((name) => ({
      name,
      source: fs.readFileSync(path.join(distDir, name), 'utf8'),
    }));
  if (raw.length === 0) {
    throw new Error(`no .d.mts files in ${distDir}`);
  }
  function isEntry(name: string) {
    return entryNames().has(name.replace(/\.d\.mts$/, ''));
  }
  const chunkFiles = raw.filter((f) => !isEntry(f.name));
  const chunkExports = new Map(
    chunkFiles.map((f): [string, Map<string, string>] => [
      `./${f.name.replace(/\.d\.mts$/, '.mjs')}`,
      chunkExportMap(f.source),
    ]),
  );
  const files = raw
    .map((f) => ({
      name: normalizeChunkName(f.name),
      body: normalizeDeclaration(f.source, {
        isEntry: isEntry(f.name),
        chunkExports,
      }),
    }))
    .sort((a, b) =>
      a.name === b.name
        ? a.body.localeCompare(b.body)
        : a.name.localeCompare(b.name),
    );
  const header =
    '// @ekrooh/bare public type surface (normalized dist/*.d.mts).\n' +
    `// Generated; do not edit. Regenerate: ${UPDATE_COMMAND}\n`;
  return header + files.map((f) => `\n// ==== ${f.name}\n${f.body}\n`).join('');
}

function main(argv: string[]): number {
  function arg(flag: string) {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  }
  const distDir = path.resolve(arg('--dist') ?? path.join(ROOT, 'dist'));
  const out = path.resolve(arg('--out') ?? SNAPSHOT_PATH);
  const snapshot = buildApiSnapshot(distDir);
  if (argv.includes('--update')) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, snapshot);
    console.log(`api-snapshot: wrote ${path.relative(ROOT, out)}`);
    return 0;
  }
  const committed = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null;
  if (committed === snapshot) {
    console.log('api-snapshot: public type surface matches');
    return 0;
  }
  console.error(
    committed === null
      ? `api-snapshot: ${path.relative(ROOT, out)} is missing. Run: ${UPDATE_COMMAND}`
      : `api-snapshot: the public type surface changed. Review the diff as a ` +
          `stability-boundary change, then run: ${UPDATE_COMMAND}`,
  );
  return 1;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exit(main(process.argv.slice(2)));
}
