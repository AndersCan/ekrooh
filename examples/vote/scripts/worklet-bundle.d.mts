/** Types for `scripts/worklet-bundle.mjs` (imported by `worklet-bundle.test.ts`). */
export declare const bundlePath: string;
export declare function etagFor(bytes: Uint8Array | string): string;
export interface BundleRoute {
  set(bytes: Uint8Array): void;
  handle(
    req: {
      url?: string;
      headers: Record<string, string | string[] | undefined>;
    },
    res: {
      statusCode: number;
      setHeader(name: string, value: string | number | readonly string[]): void;
      end(body?: string | Uint8Array): void;
    },
    next: () => void,
  ): void;
}
export declare function createBundleRoute(): BundleRoute;
