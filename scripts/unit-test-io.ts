/** Reads a text file; injected so the check never touches the real disk. */
export type ReadText = (path: string) => string;

export interface UnitTestIoOptions {
  readText: ReadText;
}

const UNIT_TEST_FILE = /\.test\.(ts|mjs|js)$/;
const E2E_FILE = /\.e2e\.test\.(ts|mjs|js)$/;
const E2E_FOLDER = /(^|\/)e2e\//;

const PATTERNS: ReadonlyArray<{ what: string; test: RegExp }> = [
  { what: 'temp folder', test: /mkdtemp/ },
  { what: 'temp dir', test: /tmpdir\(/ },
  { what: 'home dir', test: /homedir\(/ },
  {
    what: 'child_process import',
    test: /(?:from\s+|import\(\s*)['"](?:node:)?child_process['"]/,
  },
  { what: 'bare subprocess', test: /bare-subprocess/ },
];

/** True for a unit test file: `.test.ts/mjs/js`, not e2e, not under `e2e/`. */
export function isUnitTestFile(path: string): boolean {
  return (
    UNIT_TEST_FILE.test(path) && !E2E_FILE.test(path) && !E2E_FOLDER.test(path)
  );
}

/**
 * Lists `"<path>: <what>"` for every unit test file whose text uses real
 * temp folders, the home folder or real processes. Sorted.
 */
export function findUnitTestIo(
  files: readonly string[],
  options: UnitTestIoOptions,
): string[] {
  const findings: string[] = [];
  for (const file of files) {
    if (!isUnitTestFile(file)) continue;
    const text = options.readText(file);
    for (const pattern of PATTERNS) {
      if (pattern.test.test(text)) findings.push(`${file}: ${pattern.what}`);
    }
  }
  return findings.sort();
}
