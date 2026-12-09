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
  it('is unsupported when IANA lists no WHOIS server for the TLD', async () => {
    whoisDomain.mockRejectedValue(
      new Error('TLD for "example.gr" not supported'),
    );
    expect(await getWhoisOutcome('example.gr')).toEqual({
      status: 'unsupported',
    });
  });

  // whoiser throws this when IANA's reply lacks the TLD record, e.g. a socket
  // that closed early, so a later try can succeed.
  it('is unknown, not unsupported, when IANA gave no record for the TLD', async () => {
    whoisDomain.mockRejectedValue(new Error('TLD "jp" not found'));
    expect(await getWhoisOutcome('example.jp')).toEqual({ status: 'unknown' });
  });

  it('is unknown, not unsupported, when a server exists but the lookup failed', async () => {
    whoisDomain.mockRejectedValue(new Error('Timeout'));
    expect(await getWhoisOutcome('example.com')).toEqual({ status: 'unknown' });
  });
});
