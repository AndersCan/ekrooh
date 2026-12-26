import { describe, expect, it } from 'vite-plus/test';
import { constants } from 'node:os';
import { harnessExitCode } from './exit-code';

const signalNumbers: Record<string, number> = constants.signals;

describe('harnessExitCode', () => {
  it('keeps the child exit code', () => {
    expect(harnessExitCode({ code: 0 }, signalNumbers)).toBe(0);
    expect(harnessExitCode({ code: 3 }, signalNumbers)).toBe(3);
  });

  it('exits 128 + signal number when the child is killed by SIGKILL', () => {
    expect(harnessExitCode({ signal: 'SIGKILL' }, signalNumbers)).toBe(137);
  });

  it('exits 128 + signal number for SIGTERM', () => {
    expect(harnessExitCode({ signal: 'SIGTERM' }, signalNumbers)).toBe(143);
  });

  it('exits non-zero when neither code nor signal is set', () => {
    expect(harnessExitCode({}, signalNumbers)).toBe(1);
  });

  it('exits non-zero for an unknown signal name', () => {
    expect(harnessExitCode({ signal: 'SIGFAKE' }, signalNumbers)).toBe(128);
  });
});
