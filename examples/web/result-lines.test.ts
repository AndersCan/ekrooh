import fs from 'node:fs';
import { expect, it } from 'vite-plus/test';

function read(relative: string): string {
  return fs.readFileSync(new URL(relative, import.meta.url), 'utf8');
}

it('the iOS UI test recognises every result line the page shows, and no button label', () => {
  const swift = read('../ios-app/UITests/IOSAppUITests.swift');
  const pattern = /resultPattern =\s*"([^"]+)"/.exec(swift)?.[1];
  const isResult = new RegExp(`^(?:${pattern})$`);
  const page = read('./main.web.ts');
  const lines: string[] = [];
  for (const [call] of page.matchAll(/\$lastResult\.set\([\s\S]*?\);/g)) {
    for (const [, line] of call.matchAll(/[`']([^`']+)[`']/g)) lines.push(line);
  }
  expect(lines).toHaveLength(12);
  expect(lines.filter((line) => !isResult.test(line))).toEqual([]);
  expect(isResult.test('Storage permission')).toBe(false);
});
