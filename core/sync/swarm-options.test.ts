import { describe, expect, it } from 'vite-plus/test';
import { swarmOptions } from './swarm-options';

const seed = Buffer.alloc(32, 7);

describe('swarmOptions', () => {
  it('passes the seed, a 16-peer limit and the lowest port for 0', () => {
    expect(swarmOptions(seed, { random: () => 0 })).toEqual({
      seed,
      maxPeers: 16,
      port: 10000,
    });
  });

  it('picks the port from 10000-59999 with the random number', () => {
    const ports = [0.5, 0.99999].map(
      (n) => swarmOptions(seed, { random: () => n }).port,
    );
    expect(ports).toEqual([35000, 59999]);
  });
});
