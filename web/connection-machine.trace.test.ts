import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import {
  type ConnectionMachine,
  type ConnectionStateName,
  createConnectionMachine,
} from './connection-machine';

/**
 * The connection behaviour an app sees, recorded state by state. It runs on
 * the machine's own real clock (with fake platform timers) and imports nothing
 * from mantaq, so the same file runs against any mantaq version.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const sends = {
  loginOk: (connection) => connection.sendLoginOk(),
  loginFail: (connection) => connection.sendLoginFail(),
  open: (connection) => connection.sendOpen(),
  close: (connection) => connection.sendClose(),
  replaced: (connection) => connection.sendReplaced(),
  wake: (connection) => connection.sendWake(),
  stop: (connection) => connection.sendStop(),
} satisfies Record<string, (connection: ConnectionMachine) => void>;

type Send = keyof typeof sends;

function traced(
  overrides: Partial<Parameters<typeof createConnectionMachine>[0]> = {},
) {
  const connection = createConnectionMachine({
    url: 'ws://test',
    maxRetries: 2,
    initialBackoffMs: 250,
    maxBackoffMs: 2000,
    random: () => 1,
    ...overrides,
  });
  const startedAt = Date.now();
  const trace: string[] = [];
  connection.onChange((state) => {
    const flags = [
      connection.isReplaced() ? ' replaced' : '',
      connection.isDegraded() ? ' degraded' : '',
    ].join('');
    const elapsed = Date.now() - startedAt;
    trace.push(`${elapsed} ${state}${flags}`);
  });
  /** Sends each event; a number lets that many ms pass. */
  function run(...steps: Array<Send | number>) {
    for (const step of steps) {
      if (typeof step === 'number') vi.advanceTimersByTime(step);
      else sends[step](connection);
    }
  }
  return { connection, trace, run };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('connection trace', () => {
  it('connect, drop, retry, reconnect, close', () => {
    const { trace, run } = traced();
    run('loginOk', 40, 'open', 100, 'close', 250, 'open', 10, 'stop', HOUR_MS);
    expect(trace).toEqual([
      '0 idle',
      '0 opening',
      '40 connected',
      '140 backoff',
      '390 opening',
      '390 connected',
      '400 closed',
    ]);
  });

  it('a long outage: growing waits, degraded, then a stable socket starts over', () => {
    const { trace, run } = traced();
    run('loginOk', 'open', 'close', 250, 'close', 500, 'close', 1000, 'close');
    run(2000, 'close', 2000, 'open', 5000, 'close', 250);
    expect(trace).toEqual([
      '0 idle',
      '0 opening',
      '0 connected',
      '0 backoff',
      '250 opening',
      '250 backoff',
      '750 opening',
      '750 backoff degraded',
      '1750 opening degraded',
      '1750 backoff degraded',
      '3750 opening degraded',
      '3750 backoff degraded',
      '5750 opening degraded',
      '5750 connected',
      '10750 connected',
      '10750 backoff',
      '11000 opening',
    ]);
  });

  it('sockets that never open: 10 s each, then a give-up that wake undoes', () => {
    const { trace, run } = traced();
    run('loginOk', 60_000, 'wake', 'loginOk', 'open');
    expect(trace).toEqual([
      '0 idle',
      '0 opening',
      '10000 backoff',
      '10250 opening',
      '20250 backoff',
      '20750 opening',
      '30750 gaveUp',
      '60000 idle',
      '60000 opening',
      '60000 connected',
    ]);
  });

  it('rejected upgrades: no give-up before the 10 s boot window', () => {
    const { trace, run } = traced();
    run('loginOk');
    for (let i = 0; i < 6; i++) run('close', 2000);
    run('close');
    expect(trace).toEqual([
      '0 idle',
      '0 opening',
      '0 backoff',
      '250 opening',
      '2000 backoff',
      '2500 opening',
      '4000 backoff',
      '5000 opening',
      '6000 backoff',
      '8000 opening',
      '8000 backoff',
      '10000 opening',
      '10000 gaveUp',
    ]);
  });

  it('a replaced socket waits 30 s, or until wake', () => {
    const { trace, run } = traced();
    run('loginOk', 'open', 'replaced', 30_000, 'open', 'replaced', 'wake', 1);
    expect(trace).toEqual([
      '0 idle',
      '0 opening',
      '0 connected',
      '0 backoff replaced',
      '30000 opening',
      '30000 connected',
      '30000 backoff replaced',
      '30000 opening',
    ]);
  });
});

describe('every event in every state', () => {
  /** `reported` lists each event that changes the state; the others report none. */
  const states: Array<{
    from: ConnectionStateName;
    reach: Send[];
    reported: Partial<Record<Send, string>>;
  }> = [
    {
      from: 'idle',
      reach: [],
      reported: { loginOk: 'opening', loginFail: 'gaveUp', stop: 'closed' },
    },
    {
      from: 'opening',
      reach: ['loginOk'],
      reported: {
        open: 'connected',
        close: 'backoff',
        replaced: 'backoff',
        stop: 'closed',
      },
    },
    {
      from: 'connected',
      reach: ['loginOk', 'open'],
      reported: {
        close: 'backoff',
        replaced: 'backoff replaced',
        stop: 'closed',
      },
    },
    {
      from: 'backoff',
      reach: ['loginOk', 'close'],
      reported: { wake: 'opening', stop: 'closed' },
    },
    {
      from: 'gaveUp',
      reach: ['loginFail'],
      reported: { wake: 'idle', stop: 'closed' },
    },
    { from: 'closed', reach: ['stop'], reported: {} },
  ];
  const events: Send[] = [
    'loginOk',
    'loginFail',
    'open',
    'close',
    'replaced',
    'wake',
    'stop',
  ];
  const cells = states.flatMap((entry) =>
    events.map((send) => ({ ...entry, send })),
  );

  it.each(cells)('$from + $send', ({ from, reach, reported, send }) => {
    const { connection, trace, run } = traced();
    run(...reach);
    expect(connection.state()).toBe(from);
    trace.length = 0;
    run(send);
    const next = reported[send];
    expect(trace).toEqual(next === undefined ? [] : [`0 ${next}`]);
  });

  const resting = states.filter(({ from }) =>
    ['idle', 'gaveUp', 'closed'].includes(from),
  );

  it.each(resting)('$from has no timer running', ({ reach }) => {
    const { trace, run } = traced();
    run(...reach);
    trace.length = 0;
    run(DAY_MS);
    expect(trace).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('an event sent from inside a state report', () => {
  function answering(during: ConnectionStateName, send: Send) {
    const traceOf = traced();
    let answered = false;
    traceOf.connection.onChange((reported) => {
      if (answered || reported !== during) return;
      answered = true;
      sends[send](traceOf.connection);
      // Handled at once: the caller reads the new state on its next line.
      const state = traceOf.connection.state();
      traceOf.trace.push(`after ${send}: ${state}`);
    });
    return traceOf;
  }

  it('close() while a drop is reported cancels the retry', () => {
    const { trace, run } = answering('backoff', 'stop');
    run('loginOk', 'open', 'close', HOUR_MS);
    expect(trace).toEqual([
      '0 idle',
      '0 opening',
      '0 connected',
      '0 backoff',
      '0 closed',
      'after stop: closed',
    ]);
  });

  it('close() while a timed retry is reported stays closed', () => {
    const { trace, run } = answering('opening', 'stop');
    run('loginOk', HOUR_MS);
    expect(trace).toEqual([
      '0 idle',
      '0 opening',
      '0 closed',
      'after stop: closed',
    ]);
  });

  it('a restart while idle is reported opens again', () => {
    const { connection, trace, run } = traced();
    let gaveUp = false;
    connection.onChange((state) => {
      if (state === 'gaveUp') gaveUp = true;
      if (state === 'idle' && gaveUp) connection.sendLoginOk();
    });
    run('loginFail', 'wake', 'open');
    expect(trace).toEqual([
      '0 idle',
      '0 gaveUp',
      '0 idle',
      '0 opening',
      '0 connected',
    ]);
  });

  it('a socket that fails while a timed retry is reported backs off again', () => {
    const { connection, trace, run } = traced();
    connection.onChange((state) => {
      if (state === 'opening' && Date.now() > startedAt) connection.sendClose();
    });
    const startedAt = Date.now();
    run('loginOk', 'open', 'close', 800);
    expect(trace).toEqual([
      '0 idle',
      '0 opening',
      '0 connected',
      '0 backoff',
      '250 opening',
      '250 backoff',
      '750 opening',
      '750 backoff degraded',
    ]);
  });

  it('a throwing listener does not stop the connection', () => {
    const { connection, trace, run } = traced();
    connection.onChange(() => {
      throw new Error('listener failed');
    });
    run('loginOk', 'open', 'close', 250);
    expect(trace).toEqual([
      '0 idle',
      '0 opening',
      '0 connected',
      '0 backoff',
      '250 opening',
    ]);
  });
});
