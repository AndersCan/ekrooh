/**
 * Run: node --test .github/scripts/starter-ios-journey.test.mjs
 * Source checks on the Starter / ios job: the two-device sync runs in Chromium
 * after the iPhone build, and the job no longer drives the Simulator with
 * Maestro or simctl.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const workflow = fs.readFileSync(
  new URL('../workflows/starter.yml', import.meta.url),
  'utf8',
);

// The ios job's text, up to the next job key under `jobs:`.
const match = workflow.match(
  /\n {2}ios:\n([\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|$)/,
);
const job = match ? match[1] : '';

test('the ios job is present', () => {
  assert.notEqual(job, '', 'missing the ios job');
});

test('the ios job runs the Chromium journey after the iPhone build', () => {
  const build = job.indexOf('name: Build for the iOS Simulator');
  const journey = job.indexOf('name: Two devices vote in Chromium');
  assert.notEqual(build, -1, 'missing the iPhone build step');
  assert.notEqual(journey, -1, 'missing the Chromium journey step');
  assert.ok(journey > build, 'the journey runs before the build');
  assert.match(
    job,
    /run: node \.github\/scripts\/starter-vote-journey\.mjs "\$STARTER_DIR"/,
  );
});

test('the ios job no longer drives the Simulator with Maestro or simctl', () => {
  assert.doesNotMatch(job, /simctl|maestro/i);
});
