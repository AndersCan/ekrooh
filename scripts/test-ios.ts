#!/usr/bin/env node
/**
 * Run the iOS host XCTest suite (`ios/Tests/BareHostTests`) on the simulator
 * via the reference app's `ios-app` scheme.
 *
 * Usage:
 *   node scripts/test-ios.ts
 *
 * Picks the first available iPhone simulator so the command is portable across
 * Xcode versions. Requires the generated project and resources
 * (`npm run build:ios`) plus `prebuilds/ios` (`npm run prebuilds`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface Simulator {
  name: string;
}

interface SimulatorList {
  devices: Record<string, Simulator[]>;
}

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * Fixed, git-ignored (`**\/build/`) path. xcodebuild refuses an existing
 * bundle, so the old one is removed first. CI uploads it when the run fails.
 */
const resultBundle = path.join(
  root,
  'examples/ios-app/build/xcresult/ios-test.xcresult',
);

function main(): void {
  const project = path.join(root, 'examples/ios-app/ios-app.xcodeproj');

  if (
    !existsSync(path.join(root, 'examples/ios-app/Resources/main.core.bundle'))
  ) {
    console.error(
      'Missing examples/ios-app/Resources/. Run `npm run build:ios` first ' +
        '(and `npm run prebuilds` once for prebuilds/ios/BareKit.xcframework).',
    );
    process.exit(1);
  }

  const devices: SimulatorList = JSON.parse(
    execFileSync(
      'xcrun',
      ['simctl', 'list', 'devices', 'available', '--json'],
      { encoding: 'utf8' },
    ),
  );

  const name = Object.values(devices.devices)
    .flat()
    .find((device) => device.name.includes('iPhone'))?.name;

  if (!name) {
    console.error('No available iPhone simulator found.');
    process.exit(1);
  }

  console.log(`Running tests on ${name}...`);
  rmSync(resultBundle, { recursive: true, force: true });
  mkdirSync(path.dirname(resultBundle), { recursive: true });
  execFileSync(
    'xcodebuild',
    [
      'test',
      '-project',
      project,
      '-scheme',
      'ios-app',
      '-destination',
      `platform=iOS Simulator,name=${name}`,
      '-resultBundlePath',
      resultBundle,
    ],
    { cwd: root, stdio: 'inherit' },
  );
}

main();
