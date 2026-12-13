/** Lowest DHT port a device picks. */
const FIRST_PORT = 10000;
/** How many ports a device picks from. */
const PORT_COUNT = 50000;

/** What createSync passes to Hyperswarm. */
export interface SwarmOptions {
  seed: Buffer;
  maxPeers: number;
  port: number;
}

/** Where swarmOptions gets its randomness. */
export interface SwarmOptionsInput {
  /** Returns a number with 0 <= n < 1, as Math.random does. */
  random: () => number;
}

/**
 * Hyperswarm options for one device: key seed, at most 16 peers, and a DHT
 * port from 10000-59999 picked with `random`. Two emulators on one computer
 * share 10.0.2.15; a random port there answers nobody, so their connection
 * uses the holepunch. The bound port can be up to four above the pick.
 */
export function swarmOptions(
  seed: Buffer,
  input: SwarmOptionsInput,
): SwarmOptions {
  return {
    seed,
    maxPeers: 16,
    port: FIRST_PORT + Math.floor(input.random() * PORT_COUNT),
  };
}
