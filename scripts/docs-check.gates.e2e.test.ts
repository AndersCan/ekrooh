import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'apps/docs/src/content/docs');

// Each probe is one docs page. Its name is the marker the output is grepped for.
const PROBES: Record<string, string[]> = {
  'probe-gd-control': [
    'Open `http://127.0.0.1:8080/?token=abc123` to test it.',
  ],
  'probe-gd-not-prod': [
    'Open `http://127.0.0.1:8080/?token=abc123` to test it (not for production).',
  ],
  'probe-gd-legit': ['There is no `?token=` query-param path.'],
  'probe-gb-named': [
    "import { noSuchExport } from '@ekrooh/bare/noSuchSubpath';",
  ],
  'probe-gb-default': ["import Other from '@ekrooh/bare/noSuchSubpath';"],
  'probe-gb-default-named': [
    "import Other, { noSuchExport } from '@ekrooh/bare/noSuchSubpath';",
  ],
  'probe-gb-root-default': ["import Other from '@ekrooh/bare/plugins';"],
  'probe-gb-alias-ok': [
    "import { createDefaultPlugins as make } from '@ekrooh/bare/plugins';",
  ],
  'probe-gb-alias-bad': [
    "import { make as createDefaultPlugins } from '@ekrooh/bare/plugins';",
  ],
  'probe-gd-never': ['The `?token=` query must never be used.'],
  'probe-gd-removed': ['The `?token=` query was removed in 0.8.'],
  'probe-gd-other-removed': [
    'Log in with `https://app.example/?token=abc123` and keep the session; the header form was removed.',
  ],
  'probe-gd-two': ['There is no `?token=` path, so open `/?token=abc123`.'],
  'probe-gd-bare-no': [
    'Send `?token=abc123` on the first request, no matter what.',
  ],
  'probe-gd-comma': [
    'Log in with `?token=` and keep the session, the header form was removed.',
  ],
  'probe-gd-angle-removed': ['The `?token=<token>` query was removed in 0.8.'],
  'probe-gd-double-quoted': [
    'Log in with `?token="abc123"` and the header form was removed.',
  ],
  'probe-gd-single-quoted': [
    "Log in with `?token='abc123'` and the header form was removed.",
  ],
  'probe-gd-backticked': [
    'Log in with `?token=`abc123`` and the header form was removed.',
  ],
  'probe-gd-value-no': ['There is no `?token=abc123` query in 0.8.'],
};

interface PageForOptions {
  lines: string[];
}

function pageFor(name: string, options: PageForOptions): string {
  const isImport = name.startsWith('probe-gb');
  const body = isImport ? ['```js', ...options.lines, '```'] : options.lines;
  return ['---', 'title: probe', '---', '', ...body, ''].join('\n');
}

let output = '';

beforeAll(() => {
  for (const [name, lines] of Object.entries(PROBES)) {
    fs.writeFileSync(path.join(DOCS, `${name}.mdx`), pageFor(name, { lines }));
  }
  /**
   * The script exits 1 on any failure, including the unrelated missing dist/,
   * so the exit status is ignored and only the reported lines are read.
   */
  const run = spawnSync('node', ['scripts/docs-check.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 280_000,
  });
  output = `${run.stdout}${run.stderr}`;
}, 300_000);

afterAll(() => {
  for (const name of Object.keys(PROBES)) {
    fs.rmSync(path.join(DOCS, `${name}.mdx`), { force: true });
  }
});

function reportedLines(name: string): string[] {
  return output.split('\n').filter((line) => line.includes(`${name}.mdx`));
}

describe('docs-check Gate D: ?token= exemption', () => {
  it('flags a ?token= usage line with no negation', () => {
    expect(reportedLines('probe-gd-control')).toEqual([
      expect.stringContaining('there is no `?token=` auth path'),
    ]);
  });

  it('flags a ?token= usage line whose only "not" is a parenthetical', () => {
    expect(reportedLines('probe-gd-not-prod')).toEqual([
      expect.stringContaining('there is no `?token=` auth path'),
    ]);
  });

  it('keeps passing a line that says the ?token= path does not exist', () => {
    expect(reportedLines('probe-gd-legit')).toEqual([]);
  });

  it('keeps passing a ?token= line that says it must never be used', () => {
    expect(reportedLines('probe-gd-never')).toEqual([]);
  });

  it('keeps passing a ?token= line that says it was removed', () => {
    expect(reportedLines('probe-gd-removed')).toEqual([]);
  });

  it('flags a ?token= usage line that says something else was removed', () => {
    expect(reportedLines('probe-gd-other-removed')).toEqual([
      expect.stringContaining('there is no `?token=` auth path'),
    ]);
  });

  it('flags a ?token= usage on a line that also denies it', () => {
    expect(reportedLines('probe-gd-two')).toEqual([
      expect.stringContaining('there is no `?token=` auth path'),
    ]);
  });

  it('flags a ?token= line whose only negation is a bare "no"', () => {
    expect(reportedLines('probe-gd-bare-no')).toEqual([
      expect.stringContaining('?token='),
    ]);
  });

  it('flags a bare ?token= line whose denial follows a comma', () => {
    expect(reportedLines('probe-gd-comma')).toEqual([
      expect.stringContaining('there is no `?token=` auth path'),
    ]);
  });

  it('flags a placeholder ?token=<token> usage that says it was removed', () => {
    expect(reportedLines('probe-gd-angle-removed')).toEqual([
      expect.stringContaining('there is no `?token=` auth path'),
    ]);
  });

  it.each(['double-quoted', 'single-quoted', 'backticked'])(
    'flags a %s ?token= value beside an unrelated "removed"',
    (kind) => {
      expect(reportedLines(`probe-gd-${kind}`)).toEqual([
        expect.stringContaining('there is no `?token=` auth path'),
      ]);
    },
  );

  it('flags a "no ?token=abc123" usage line, since a value is usage', () => {
    expect(reportedLines('probe-gd-value-no')).toEqual([
      expect.stringContaining('there is no `?token=` auth path'),
    ]);
  });
});

describe('docs-check Gate B: @ekrooh/bare imports', () => {
  const unknown = 'unknown subpath @ekrooh/bare/noSuchSubpath';

  it('checks the subpath of a named-only import', () => {
    expect(reportedLines('probe-gb-named')).toEqual([
      expect.stringContaining(unknown),
    ]);
  });

  it('checks the subpath of a default-only import', () => {
    expect(reportedLines('probe-gb-default')).toEqual([
      expect.stringContaining(unknown),
    ]);
  });

  it('checks the subpath of a default plus named import', () => {
    expect(reportedLines('probe-gb-default-named')).toEqual([
      expect.stringContaining(unknown),
    ]);
  });

  it('checks the default binding of an import', () => {
    expect(reportedLines('probe-gb-root-default')).toEqual([
      expect.stringContaining('does not export default'),
    ]);
  });

  it('accepts an aliased import of a real export', () => {
    expect(reportedLines('probe-gb-alias-ok')).toEqual([]);
  });

  it('checks the imported name of an aliased import, not the local one', () => {
    expect(reportedLines('probe-gb-alias-bad')).toEqual([
      expect.stringContaining('does not export make'),
    ]);
  });
});
