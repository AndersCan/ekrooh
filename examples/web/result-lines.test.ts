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
  expect(isResult.test('PING failed: line one\nline two')).toBe(true);
  const labels = [...page.matchAll(/([^<>]*)<\/button>/g)].map(([, label]) =>
    label.trim(),
  );
  expect(labels).toEqual([
    'Ping',
    'Payload Echo',
    'Roundtrip',
    'Storage permission',
    'Pick image',
    'Capture image',
  ]);
  expect(labels.filter((label) => isResult.test(label))).toEqual([]);
});

it('the iOS UI test matches result text with the named pattern, not a hand-written one', () => {
  const swift = read('../ios-app/UITests/IOSAppUITests.swift');
  expect({
    predicate: swift
      .slice(swift.indexOf('func resultText'))
      .split('\n')[1]
      ?.trim(),
    handWrittenPattern: swift.includes('.*(ok:|failed:).*'),
  }).toEqual({
    predicate:
      'let predicate = NSPredicate(format: "label MATCHES %@", Self.resultPattern)',
    handWrittenPattern: false,
  });
});

it('the iOS UI test keeps the no-result fallback and asserts it in the miss message', () => {
  const swift = read('../ios-app/UITests/IOSAppUITests.swift');
  expect({
    fallback: swift.includes(
      'match.exists ? match.label : "<no result rendered>"',
    ),
    missMessage: swift.includes('message.contains("<no result rendered>")'),
  }).toEqual({ fallback: true, missMessage: true });
});
