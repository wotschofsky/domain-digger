import type * as Whoiser from 'whoiser';
import { describe, expect, it, vi } from 'vitest';

import { UserFacingError } from './user-facing-error';
import { getWhoisOutcome, lookupWhois } from './whois';

const { whoisDomain } = vi.hoisted(() => ({ whoisDomain: vi.fn() }));
vi.mock('whoiser', async (importOriginal) => ({
  ...(await importOriginal<typeof Whoiser>()),
  whoisDomain,
}));

describe('lookupWhois', () => {
  it('fails retryably when every WHOIS server errored', async () => {
    // whoiser resolves socket errors and timeouts instead of rejecting.
    whoisDomain.mockResolvedValue({ 'whois.example': { error: 'Timeout' } });
    const lookup = lookupWhois('example.com');
    await expect(lookup).rejects.toBeInstanceOf(UserFacingError);
    await expect(lookup).rejects.toMatchObject({
      payload: { title: 'WHOIS lookup failed', retryable: true },
    });
  });
});

describe('getWhoisOutcome', () => {
  it.each(['TLD for "example.gr" not supported', 'TLD "gr" not found'])(
    'is unsupported when whoiser knows no server for the TLD: %s',
    async (message) => {
      whoisDomain.mockRejectedValue(new Error(message));
      expect(await getWhoisOutcome('example.gr')).toEqual({
        status: 'unsupported',
      });
    },
  );

  it('is unknown, not unsupported, when a server exists but the lookup failed', async () => {
    whoisDomain.mockRejectedValue(new Error('Timeout'));
    expect(await getWhoisOutcome('example.com')).toEqual({ status: 'unknown' });
  });
});
