import type * as Whoiser from 'whoiser';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RdapRecord } from './rdap-record';
import { UserFacingError } from './user-facing-error';
import { getWhoisOutcome, lookupWhois } from './whois';

const { whoisDomain, lookupRdap } = vi.hoisted(() => ({
  whoisDomain: vi.fn(),
  lookupRdap: vi.fn(),
}));
vi.mock('whoiser', async (importOriginal) => ({
  ...(await importOriginal<typeof Whoiser>()),
  whoisDomain,
}));
vi.mock('./rdap', () => ({ lookupRdap }));

const verisignWhois = () =>
  whoisDomain.mockResolvedValue({
    'whois.verisign-grs.com': {
      Registrar: 'Example Registrar, Inc.',
      __raw: 'Domain Name: EXAMPLE.COM',
    },
  });

beforeEach(() => {
  vi.resetAllMocks();
  lookupRdap.mockResolvedValue({ status: 'unsupported' });
});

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
  it('takes the fields from an RDAP answer for the base domain, without asking WHOIS', async () => {
    lookupRdap.mockResolvedValue({
      status: 'found',
      record: new RdapRecord({
        objectClassName: 'domain',
        entities: [
          {
            roles: ['registrar'],
            vcardArray: ['vcard', [['fn', {}, 'text', 'MarkMonitor Inc.']]],
          },
        ],
        events: [
          { eventAction: 'registration', eventDate: '1997-09-15T04:00:00Z' },
        ],
        secureDNS: { delegationSigned: false },
      }),
    });
    expect(await getWhoisOutcome('www.google.com')).toEqual({
      status: 'registered',
      registrar: 'MarkMonitor Inc.',
      createdAt: '1997-09-15',
      dnssec: 'unsigned',
    });
    expect(lookupRdap).toHaveBeenCalledExactlyOnceWith('google.com');
    expect(whoisDomain).not.toHaveBeenCalled();
  });

  it('is registered with null fields for an RDAP answer that lists none', async () => {
    lookupRdap.mockResolvedValue({
      status: 'found',
      record: new RdapRecord({ objectClassName: 'domain' }),
    });
    expect(await getWhoisOutcome('google.de')).toEqual({
      status: 'registered',
      registrar: null,
      createdAt: null,
      dnssec: null,
    });
  });

  it('is unregistered for a name RDAP does not know, without asking WHOIS', async () => {
    lookupRdap.mockResolvedValue({ status: 'not-found' });
    expect(await getWhoisOutcome('example.com')).toEqual({
      status: 'unregistered',
    });
    expect(whoisDomain).not.toHaveBeenCalled();
  });

  it.each(['unsupported', 'failed', 'rate-limited'])(
    'answers from WHOIS when RDAP is %s',
    async (status) => {
      lookupRdap.mockResolvedValue({ status });
      verisignWhois();
      expect(await getWhoisOutcome('example.com')).toEqual({
        status: 'registered',
        registrar: 'Example Registrar, Inc.',
        createdAt: null,
        dnssec: null,
      });
    },
  );

  it.each([
    // A rate limit is worth a later try whatever WHOIS said.
    ['rate-limited', 'rate-limited', 'TLD for "example.tools" not supported'],
    ['no-source', 'unsupported', 'TLD for "example.gr" not supported'],
    ['no-source', 'unsupported', 'TLD "gr" not found'],
    // An RDAP server exists, so a later try can work.
    ['failed', 'failed', 'TLD for "example.tools" not supported'],
    ['failed', 'unsupported', 'Timeout'],
  ])(
    'is unknown for the reason %s when RDAP is %s and WHOIS rejects with %s',
    async (reason, status, message) => {
      lookupRdap.mockResolvedValue({ status });
      whoisDomain.mockRejectedValue(new Error(message));
      expect(await getWhoisOutcome('example.com')).toEqual({
        status: 'unknown',
        reason,
      });
    },
  );
});
