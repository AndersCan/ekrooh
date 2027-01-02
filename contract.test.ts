import { describe, expect, it, vi } from 'vite-plus/test';
import fs from 'node:fs';
import path from 'node:path';
import type { HashOptions } from 'node:crypto';
import pkg from './package.json';
import { VERSION } from './core/messages';
import {
  SNAPSHOT_PATH,
  UPDATE_COMMAND,
  buildApiSnapshot,
  chunkExportMap,
  normalizeDeclaration,
} from './scripts/api-snapshot.ts';

// The `./runtime` public surface is a worklet module that imports bare-*;
// map them to Node equivalents so the export-names snapshot can load it.
vi.mock('bare-http1', async () => ({
  default: (await import('node:http')).default,
}));
vi.mock('bare-fs', async () => ({
  default: (await import('node:fs')).default,
}));
vi.mock('bare-path', async () => ({
  default: (await import('node:path')).default,
}));
vi.mock('bare-crypto', async () => {
  const crypto = await import('node:crypto');
  return {
    default: {
      ...crypto,
      createHash(algorithm: string, options?: HashOptions) {
        if (algorithm === 'blake2b-256') algorithm = 'sha256';
        return crypto.createHash(algorithm, options);
      },
    },
  };
});
vi.mock('bare-ws', async () => ({
  default: {
    Server: {
      handshake() {},
    },
    Socket: class {
      on() {}
      destroy() {}
      write() {
        return true;
      }
    },
  },
}));

/** Framework-core source: every `.ts` module under these roots (a root may be
 * a single file) ships a co-located `*.test.ts` (or `*.e2e.test.ts` when its
 * tests need real files or processes). Entry points and generated
 * bundles (`core/*.core.ts`, `*.gen.js`) are outside the roots on purpose. */
const FRAMEWORK_CORE_ROOTS = [
  'core/messages',
  'core/lib',
  'core/sync',
  'core/server',
  'core/logs',
  'core/harness',
  'core/runtime.ts',
  'plugins',
  'web',
];

const EXEMPT: Record<string, string> = {
  'core/sync/create-sync.ts':
    'thin Hyperswarm wiring; logic tested in sync-engine, real peers in smoke:sync',
  'core/messages/index.ts': 'barrel re-export',
  'core/messages/protocol.ts': 'barrel re-export',
  'core/messages/constants.ts':
    'wire constants; exercised via wire-codec tests',
  'core/messages/types.ts':
    'type definitions and CoreError; exercised indirectly',
  'core/logs/types.ts': 'type definitions only',
  'core/sync/fake-sync-files.ts': 'test fake; exercised by the sync file tests',
  'web/transports/index.ts': 'barrel re-export',
};

/** The frozen `package.json` `exports` keys. Adding, removing or renaming a
 * subpath is a stability-boundary change (charter rule 6): update this list,
 * `PUBLIC_SURFACES` and the API snapshot in the same reviewed change. */
const EXPORT_KEYS = [
  '.',
  './core',
  './runtime',
  './plugins',
  './plugins/health/events',
  './plugins/discovery/events',
  './plugins/permissions/events',
  './plugins/media/events',
  './plugins/logs/events',
  './transports',
  './sync',
  './package.json',
];

function listSourceFiles(dir: string): string[] {
  if (fs.statSync(dir).isFile()) return [dir];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

const PUBLIC_SURFACES: Record<string, { entry: string; exports: string[] }> = {
  core: {
    entry: './core/messages/index.ts',
    exports: [
      'CoreError',
      'ErrorCode',
      'MAX_FRAME_BYTES',
      'MAX_HEADER_BYTES',
      'MessageProtocol',
      'MessageType',
      'VERSION',
      'coerceErrorCode',
      'createBareRuntimeContext',
      'createPluginBus',
      'createPluginRegistry',
      'createPluginRouter',
      'createProtocolMessenger',
      'definePlugin',
      'dispatchEvent',
      'err',
      'installWebConsoleCapture',
      'invokeEvent',
      'ok',
    ],
  },
  plugins: {
    entry: './plugins/index.ts',
    exports: ['createDefaultPlugins'],
  },
  'plugins/health/events': {
    entry: './plugins/health/events.ts',
    exports: ['healthEvents', 'healthSpecs'],
  },
  'plugins/discovery/events': {
    entry: './plugins/discovery/events.ts',
    exports: ['discoveryEvents', 'discoverySpecs'],
  },
  'plugins/permissions/events': {
    entry: './plugins/permissions/events.ts',
    exports: ['permissionEvents', 'permissionSpecs'],
  },
  'plugins/media/events': {
    entry: './plugins/media/events.ts',
    exports: ['mediaEvents', 'mediaSpecs'],
  },
  'plugins/logs/events': {
    entry: './plugins/logs/events.ts',
    exports: ['logEvents', 'logsSpecs'],
  },
  transports: {
    entry: './web/transports/index.ts',
    exports: ['createMockTransport', 'createWebSocketTransport'],
  },
  sync: {
    entry: './core/sync/create-sync.ts',
    exports: ['createSync'],
  },
  runtime: {
    entry: './core/runtime.ts',
    exports: [
      'attachWebSocketProtocol',
      'collectRequestBody',
      'createLoopbackPush',
      'createLoopbackServer',
      'createWorkletRuntime',
      'getIPC',
      'resolveCliConfig',
      'resolveWorkletConfig',
    ],
  },
};

describe('presence manifest', () => {
  it('every framework-core module ships a co-located test', () => {
    const missing: string[] = [];
    for (const root of FRAMEWORK_CORE_ROOTS) {
      for (const file of listSourceFiles(root)) {
        const rel = path.relative('.', file).split(path.sep).join('/');
        if (EXEMPT[rel]) continue;
        const unit = file.replace(/\.ts$/, '.test.ts');
        const e2e = file.replace(/\.ts$/, '.e2e.test.ts');
        if (!fs.existsSync(unit) && !fs.existsSync(e2e)) missing.push(rel);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('export-surface integrity', () => {
  it('the package.json exports keys are frozen', () => {
    // A new subpath is a new stability boundary, not a silent addition.
    expect(Object.keys(pkg.exports)).toEqual(EXPORT_KEYS);
  });

  it('every code subpath is pinned by the public API snapshot', () => {
    const pinned = new Set([
      ...Object.keys(PUBLIC_SURFACES).map((k) => `./${k}`),
      // `.` is an alias of `./core` (asserted below).
      '.',
      './package.json',
    ]);
    expect(EXPORT_KEYS.filter((k) => !pinned.has(k))).toEqual([]);
    expect(pkg.exports['.']).toBe(pkg.exports['./core']);
  });

  it('every package.json exports entry resolves to a real path', () => {
    const missing: string[] = [];
    for (const [key, rel] of Object.entries(pkg.exports)) {
      if (typeof rel !== 'string') continue;
      if (!fs.existsSync(path.join('.', rel))) missing.push(`${key} -> ${rel}`);
    }
    expect(missing).toEqual([]);
  });

  it('every package.json files entry resolves to a real path', () => {
    const missing: string[] = [];
    for (const entry of pkg.files) {
      if (entry.startsWith('!')) continue;
      if (!fs.existsSync(path.join('.', entry))) missing.push(entry);
    }
    expect(missing).toEqual([]);
  });
});

describe('public API snapshot', () => {
  for (const [key, { entry, exports }] of Object.entries(PUBLIC_SURFACES)) {
    it(`@ekrooh/bare/${key} exports are frozen`, async () => {
      const mod = await import(entry);
      const actual = Object.keys(mod)
        .filter((k) => k !== 'default' && k !== '__esModule')
        .sort();
      expect(actual).toEqual([...exports].sort());
    });
  }

  it('the built type surface (dist/*.d.mts) matches the committed snapshot', () => {
    // Value names above cannot see types or signatures; this pins them. A
    // diff here is a stability-boundary change: review it, then regenerate.
    const committed = fs.existsSync(SNAPSHOT_PATH)
      ? fs.readFileSync(SNAPSHOT_PATH, 'utf8')
      : null;
    expect(
      committed,
      `api/public-api.d.mts.snap is missing. Run: ${UPDATE_COMMAND}`,
    ).not.toBeNull();
    expect(
      buildApiSnapshot(path.resolve('dist')),
      `the public type surface changed. Review the diff as a stability-boundary change, then run: ${UPDATE_COMMAND}`,
    ).toBe(committed);
  });

  it('a shared chunk that declares its exports in place snapshots like its export list', () => {
    // Newer bundler output: `export declare` in place, no trailing list.
    expect(chunkExportMap('export declare const Foo = 1;').get('Foo')).toBe(
      'Foo',
    );
    const listForm = normalizeDeclaration(
      'declare const Foo = 1;\nexport { Foo };',
      { isEntry: false },
    );
    const inlineForm = normalizeDeclaration(
      'export declare const Foo = 1;\nexport {};',
      { isEntry: false },
    );
    expect(inlineForm).toBe(listForm);
  });

  it('a name declared twice in a shared chunk is listed once', () => {
    const inlineForm = normalizeDeclaration(
      'export declare const X = 1;\nexport declare type X = number;',
      { isEntry: false },
    );
    expect(inlineForm).toBe(
      'declare const X = 1;\ndeclare type X = number;\nexport { X };',
    );
  });

  it('every inline declaration keyword in a shared chunk snapshots like its export list', () => {
    const cases: Array<[string, string]> = [
      ['export type X = number;', 'type X = number;'],
      ['export const X = 1;', 'const X = 1;'],
      ['export interface X { a: 1 }', 'interface X { a: 1 }'],
      ['export function X(): void;', 'function X(): void;'],
      ['export class X {}', 'class X {}'],
      ['export enum X { A }', 'enum X { A }'],
      ['export const enum X { A }', 'const enum X { A }'],
      [
        'export declare namespace X { const a: 1; }',
        'declare namespace X { const a: 1; }',
      ],
      [
        'export declare module X { const a: 1; }',
        'declare module X { const a: 1; }',
      ],
    ];
    for (const [inline, plain] of cases) {
      expect(chunkExportMap(inline).get('X')).toBe('X');
      const isType = /^export (?:type|interface) /.test(inline);
      const list = isType ? 'export type { X };' : 'export { X };';
      expect(
        normalizeDeclaration(`${inline}\nexport {};`, { isEntry: false }),
      ).toBe(normalizeDeclaration(`${plain}\n${list}`, { isEntry: false }));
    }
  });

  it('a shared chunk lists each in-place export once and leaves namespace members alone', () => {
    const cases: Array<[string, string]> = [
      // Two names in one declaration.
      [
        'export declare const A: Map<string, number>, B: (a: 1, b: 2) => void;',
        'declare const A: Map<string, number>, B: (a: 1, b: 2) => void;\nexport { A, B };',
      ],
      // Two statements on one line.
      [
        'export type A = 1; export type B = "}, C";',
        'type A = 1; type B = "}, C";\nexport type { A, B };',
      ],
      // A namespace member stays the namespace's own, indented or not.
      [
        'export declare namespace NS {\nexport const a: 1;\nexport { a as b };\n}\nexport declare const Top: 2;',
        'declare namespace NS {\nexport const a: 1;\nexport { a as b };\n}\ndeclare const Top: 2;\nexport { NS, Top };',
      ],
      // Exported in place and again under a minified alias.
      [
        'export declare const A = 1;\nexport { A as B };',
        'declare const A = 1;\nexport { A };',
      ],
      [
        'export declare class A {}\nexport type { A as B };',
        'declare class A {}\nexport { A };',
      ],
      // `module` and `type` are legal names, also on a line of their own.
      [
        'export declare const A: number,\n  module: string,\n  type: string;',
        'declare const A: number,\nmodule: string,\ntype: string;\nexport { A, module, type };',
      ],
      // A name that only starts like a keyword.
      ...['type$', 'module$', 'declare$', 'constü'].map(
        (name): [string, string] => [
          `export declare const A: number,\n  ${name}: string,\n  B: 1;`,
          `declare const A: number,\n${name}: string,\nB: 1;\nexport { A, B, ${name} };`,
        ],
      ),
      // Names outside ASCII are kept whole.
      [
        'export declare const café: 1, Ñ: 2;\nexport declare function größe(): void;\nexport type Ünit = 1;',
        'declare const café: 1, Ñ: 2;\ndeclare function größe(): void;\ntype Ünit = 1;\nexport type { Ünit };\nexport { café, größe, Ñ };',
      ],
      // No `;`: the next line starts a statement.
      [
        'export declare const A: number\ntype B = string',
        'declare const A: number\ntype B = string\nexport { A };',
      ],
      // A shift in an enum does not hide what follows it.
      [
        'export declare enum E { A = 1 << 2 }\nexport declare const B: 1;',
        'declare enum E { A = 1 << 2 }\ndeclare const B: 1;\nexport { B, E };',
      ],
    ];
    for (const [source, expected] of cases) {
      expect(normalizeDeclaration(source, { isEntry: false })).toBe(expected);
    }
  });

  it('a generic type with an arrow, and a string with an escaped quote, hide no later name', () => {
    // The `>` of `=>` closes no generic; the `\"` does not end the string.
    expect(
      normalizeDeclaration('export declare const A: Foo<() => void, number>;', {
        isEntry: false,
      }),
    ).toBe('declare const A: Foo<() => void, number>;\nexport { A };');
    expect(
      normalizeDeclaration('export declare const A: "a\\"b, C";', {
        isEntry: false,
      }),
    ).toBe('declare const A: "a\\"b, C";\nexport { A };');
  });

  it('an entry can import every name of a multi-name declaration, and no namespace member', () => {
    const map = chunkExportMap(
      'export declare const A: number, B: string;\nexport declare namespace NS {\nexport const a: 1;\nexport { a as b };\n}',
    );
    expect([...map.keys()].sort()).toEqual(['A', 'B', 'NS']);
  });

  it('an entry file keeps its inline declarations as written', () => {
    expect(
      normalizeDeclaration('export declare const Foo = 1;', { isEntry: true }),
    ).toBe('export declare const Foo = 1;');
  });

  it('a shared chunk mixing inline declarations and a type export list keeps both', () => {
    const mixed = normalizeDeclaration(
      'declare type B = string;\nexport declare const A = 1;\nexport type { B };',
      { isEntry: false },
    );
    expect(mixed).toBe(
      'declare type B = string;\ndeclare const A = 1;\nexport type { B };\nexport { A };',
    );
  });

  it('the snapshot normalizer ignores comments and chunk aliases, not types', () => {
    // Two builds of one surface: different hashes, minified aliases, docs.
    const chunkA = chunkExportMap('export { Foo as $, Bar as Q };');
    const chunkB = chunkExportMap('export { Foo as Z, Bar as $ };');
    const a = normalizeDeclaration(
      [
        'import { $ as Foo, Q as Bar } from "./index-Do-kTNXw.mjs";',
        "/** docs */ export declare function f(a: Foo, b: Bar, s?: '//x'): void;",
      ].join('\n'),
      { chunkExports: new Map([['./index-Do-kTNXw.mjs', chunkA]]) },
    );
    const b = normalizeDeclaration(
      [
        'import { Z as Foo, $ as Bar } from "./index-AbCdEf12.mjs";',
        '// other docs',
        "export declare function f(a: Foo, b: Bar, s?: '//x'): void;",
      ].join('\n'),
      { chunkExports: new Map([['./index-AbCdEf12.mjs', chunkB]]) },
    );
    expect(a).toBe(b);
    expect(a).toContain("'//x'");

    // A shared chunk's minified export aliases are dropped.
    expect(
      normalizeDeclaration('export { Foo as $, Bar as Q };', {
        isEntry: false,
      }),
    ).toBe(
      normalizeDeclaration('export { Bar as Z, Foo as $ };', {
        isEntry: false,
      }),
    );

    // A type change shows.
    expect(
      normalizeDeclaration(
        "export declare function f(a: Foo, s: '//x'): void;",
      ),
    ).not.toBe(a.split('\n')[1]);
  });

  it('the snapshot normalizer sees alias swaps and public renames (adv-B-7)', () => {
    const chunk = new Map([
      [
        './index-Do-kTNXw.mjs',
        chunkExportMap('export { Foo as $, Bar as Q };'),
      ],
    ]);
    // M2: the same local names bound to swapped chunk exports.
    const bound = normalizeDeclaration(
      'import { $ as Foo, Q as Bar } from "./index-Do-kTNXw.mjs";',
      { chunkExports: chunk },
    );
    const swapped = normalizeDeclaration(
      'import { Q as Foo, $ as Bar } from "./index-Do-kTNXw.mjs";',
      { chunkExports: chunk },
    );
    expect(swapped).not.toBe(bound);
    expect(swapped).toContain('Bar as Foo');
    // An import of a name the chunk does not export is an error, not a guess.
    expect(() =>
      normalizeDeclaration('import { X as Foo } from "./index-Do-kTNXw.mjs";', {
        chunkExports: chunk,
      }),
    ).toThrow(/not exported/);
    // M3: an entry file renaming a public export to a short alias.
    expect(
      normalizeDeclaration('export { PluginBus as PB, ok };', {
        isEntry: true,
      }),
    ).not.toBe(
      normalizeDeclaration('export { PluginBus, ok };', { isEntry: true }),
    );
  });

  it('wire protocol VERSION is pinned at 1', () => {
    expect(VERSION).toBe(1);
  });

  it('the built dist surface matches the source exports', async () => {
    for (const [key, { entry }] of Object.entries(PUBLIC_SURFACES)) {
      const distRel = (pkg.exports as Record<string, string>)[`./${key}`];
      if (typeof distRel !== 'string' || !distRel.startsWith('./dist/')) {
        continue;
      }
      const names = (m: unknown) =>
        Object.keys(m as Record<string, unknown>)
          .filter((k) => k !== 'default' && k !== '__esModule')
          .sort();
      const sourceMod = await import(entry);
      const distMod = await import(distRel);
      expect(names(distMod), `@ekrooh/bare/${key} dist === source`).toEqual(
        names(sourceMod),
      );
    }
  });
});
