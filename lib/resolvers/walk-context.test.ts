import { describe, expect, it, vi } from 'vitest';

import { WalkContext } from './walk-context';

type Walk = WalkContext<string, string>;

const run = (walk: (context: Walk) => Promise<string>, deadlineMs?: number) =>
  WalkContext.run<string, string>(walk, deadlineMs);

describe('WalkContext', () => {
  it('throws once a walk takes more than 1000 steps or goes more than 20 levels deep', async () => {
    await run(async (walk) => {
      for (let i = 0; i < 1000; i++) walk.enter('example.com', 'A');

      expect(walk.hasStepsLeft).toBe(false);

      expect(() => walk.enter('example.com', 'A')).toThrow(
        'DNS traversal budget exhausted while resolving example.com',
      );

      return '';
    });

    await run(async (walk) => {
      let deep = walk;
      for (let i = 0; i < 20; i++) deep = deep.descend();
      deep.enter('example.com', 'A');

      expect(() => deep.descend().enter('example.com', 'A')).toThrow(
        'Max recursion depth exceeded while resolving example.com (type A)',
      );

      return '';
    });
  });

  it('loads at most 50 requests, refuses the 51st and reuses a pending repeat', async () => {
    await run(async (walk) => {
      const load = vi.fn(async () => 'response');
      const first = walk.send('Example.com.', 'A', '192.0.2.1', load);

      for (let i = 2; i <= 50; i++) {
        walk.send('example.com', 'A', `192.0.2.${i}`, load);
      }

      expect(walk.send('example.com', 'A', '192.0.2.51', load)).toBe(
        'exhausted',
      );

      // A repeat shares the pending response and costs nothing, even past the
      // cap and from another branch.
      expect(walk.descend().send('example.com', 'A', '192.0.2.1', load)).toBe(
        first,
      );

      expect(load).toHaveBeenCalledTimes(50);

      expect(
        walk.filterQueried('example.com', ['A'], ['192.0.2.1', '192.0.2.51']),
      ).toEqual(['192.0.2.1']);

      return '';
    });
  });

  it('detects request and NS-name cycles only within a branch', async () => {
    await run(async (walk) => {
      const load = async () => 'response';

      const branch = walk
        .continueFrom('example.com', 'A', '192.0.2.1')
        .descend();

      expect(branch.send('EXAMPLE.com', 'A', '192.0.2.1', load)).toBe('loop');
      expect(walk.send('example.com', 'A', '192.0.2.1', load)).not.toBe('loop');

      const nsBranch = walk.forkNsLookup('ns1.example.net');

      expect(() => nsBranch.descend().forkNsLookup('NS1.example.net.')).toThrow(
        'circular NS dependency (NS1.example.net.)',
      );

      expect(() => walk.forkNsLookup('ns1.example.net')).not.toThrow();

      return '';
    });
  });

  it('adopts the first fallback offered, only if the walk fails', async () => {
    await expect(
      run(async (walk) => {
        walk.offerFallback('parent delegation');
        walk.descend().offerFallback('later delegation');
        throw new Error('walk failed');
      }),
    ).resolves.toBe('parent delegation');

    await expect(
      run(async (walk) => {
        walk.offerFallback('parent delegation');
        return 'answer';
      }),
    ).resolves.toBe('answer');

    await expect(
      run(async () => {
        throw new Error('walk failed');
      }),
    ).rejects.toThrow('walk failed');
  });

  it('a fresh walk is not past its deadline; a descendant under a 0 ms one is', async () => {
    await run(async (walk) => {
      expect(walk.pastDeadline).toBe(false);
      return '';
    });

    await run(async (walk) => {
      expect(walk.descend().pastDeadline).toBe(true);
      return '';
    }, 0);
  });

  it('stops leftover work after a timeout, not after an answer', async () => {
    const load = async () => 'response';
    const timeout = { ms: 8000, error: () => new Error('timed out') };
    vi.useFakeTimers();

    try {
      let answered: Walk | undefined;

      await WalkContext.run<string, string>(
        async (walk) => {
          answered = walk;
          return 'answer';
        },
        undefined,
        timeout,
      );

      await vi.advanceTimersByTimeAsync(8000);

      // A sibling lookup that lost the race keeps its budget, even past the
      // time the timeout would have fired.
      expect(answered!.send('example.com', 'A', '192.0.2.1', load)).not.toBe(
        'exhausted',
      );

      expect(answered!.timedOut).toBe(false);

      let stalled: Walk | undefined;

      const result = WalkContext.run<string, string>(
        async (walk) => {
          stalled = walk;
          return new Promise<string>(() => {});
        },
        undefined,
        timeout,
      );

      const settled = expect(result).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(8000);
      await settled;

      expect(stalled!.send('example.com', 'A', '192.0.2.1', load)).toBe(
        'exhausted',
      );

      expect(stalled!.hasStepsLeft).toBe(false);
      expect(stalled!.timedOut).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
