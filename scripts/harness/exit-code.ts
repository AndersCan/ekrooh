/**
 * Exit status for the harness launcher once its bare child has exited.
 * A child that exited normally keeps its code. A child killed by a signal has
 * no code: report 128 + signal number (the shell convention), so a crashed
 * harness fails the e2e run. The signal table is passed in so the mapping
 * stays pure.
 */
export interface HarnessChildExit {
  code?: number;
  signal?: string;
}

export function harnessExitCode(
  child: HarnessChildExit,
  signalNumbers: Record<string, number>,
): number {
  if (child.code !== undefined) return child.code;
  if (child.signal === undefined) return 1;
  return 128 + (signalNumbers[child.signal] ?? 0);
}
