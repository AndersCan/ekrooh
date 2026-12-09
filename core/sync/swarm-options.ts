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
 * Hyperswarm options for one device: its key seed, at most 16 peers, and a DHT
 * port from 10000-59999 picked with `random`. Without a port every device
 * binds 49737. Two Android emulators on one computer share 10.0.2.15, so when
 * the second looks for the first on the LAN it can reach its own socket and
 * never connect; on a random port that address answers nobody and the
 * connection goes through the holepunch instead.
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
