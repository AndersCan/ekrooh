import { describe, expect, it } from 'vite-plus/test';
import { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { constants } from 'node:os';
import { exitWithChild, harnessExitCode } from './exit-code';

const signalNumbers: Record<string, number> = constants.signals;
// Node reports a signal-killed child with exitCode null; read it from a real ChildProcess.
const nodeNullExitCode = new ChildProcess().exitCode;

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

describe('exitWithChild', () => {
  interface RunOptions {
    signal: string | undefined;
  }

  function run(
    code: ChildProcess['exitCode'] | undefined,
    options: RunOptions,
  ): number[] {
    const child = new EventEmitter();
    const exits: number[] = [];
    exitWithChild(child, {
      exit: (status: number) => exits.push(status),
      signals: signalNumbers,
    });
    child.emit('exit', code, options.signal);
    return exits;
  }

  it('exits with the child code on a normal exit', () => {
    expect(run(0, { signal: undefined })).toEqual([0]);
  });

  it('exits 137 when the child is killed by SIGKILL', () => {
    expect(run(undefined, { signal: 'SIGKILL' })).toEqual([137]);
  });

  it('exits 143 when the child is killed by SIGTERM', () => {
    expect(run(undefined, { signal: 'SIGTERM' })).toEqual([143]);
  });

  it('exits 137 when Node reports null code and SIGKILL', () => {
    expect(run(nodeNullExitCode, { signal: 'SIGKILL' })).toEqual([137]);
  });

  it('exits 143 when Node reports null code and SIGTERM', () => {
    expect(run(nodeNullExitCode, { signal: 'SIGTERM' })).toEqual([143]);
  });
});
