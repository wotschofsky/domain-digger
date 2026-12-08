import type * as Whoiser from 'whoiser';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Rdap from './rdap';
import { RdapRateLimitError } from './rdap';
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
vi.mock('./rdap', async (importOriginal) => ({
  ...(await importOriginal<typeof Rdap>()),
  lookupRdap,
}));

// Trimmed from https://rdap.verisign.com/com/v1/domain/google.com.
const verisignRdap = () =>
  lookupRdap.mockResolvedValue({
    status: 'found',
    server: 'https://rdap.verisign.com/com/v1/',
    domain: {
      objectClassName: 'domain',
      ldhName: 'GOOGLE.COM',
      entities: [
        {
          objectClassName: 'entity',
          handle: '292',
          roles: ['registrar'],
          vcardArray: [
            'vcard',
            [
              ['version', {}, 'text', '4.0'],
              ['fn', {}, 'text', 'MarkMonitor Inc.'],
            ],
          ],
          entities: [
            {
              objectClassName: 'entity',
              roles: ['abuse'],
              vcardArray: [
                'vcard',
                [
                  ['version', {}, 'text', '4.0'],
                  ['fn', {}, 'text', ''],
                  ['tel', { type: 'voice' }, 'uri', 'tel:+1.2086851750'],
                ],
              ],
            },
          ],
        },
      ],
      events: [
        { eventAction: 'registration', eventDate: '1997-09-15T04:00:00Z' },
        { eventAction: 'expiration', eventDate: '2028-09-14T04:00:00Z' },
      ],
      secureDNS: { delegationSigned: false },
    },
  });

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
  it('reads the RDAP answer and keeps it as indented JSON, without asking WHOIS', async () => {
    lookupRdap.mockResolvedValue({
      status: 'found',
      server: 'https://rdap.verisign.com/com/v1/',
      domain: { objectClassName: 'domain', ldhName: 'EXAMPLE.COM' },
    });
    expect(await lookupWhois('example.com')).toEqual({
      source: 'rdap',
      server: 'rdap.verisign.com',
      record: {
        name: 'example.com',
        registryId: '',
        events: [],
        contacts: [],
        statuses: [],
        nameservers: [],
        delegation: null,
        dsRecords: [],
      },
      raw: '{\n  "objectClassName": "domain",\n  "ldhName": "EXAMPLE.COM"\n}',
    });
    expect(whoisDomain).not.toHaveBeenCalled();
  });

  it('has nothing to show for a name RDAP does not know, without asking WHOIS', async () => {
    lookupRdap.mockResolvedValue({
      status: 'not-found',
      server: 'https://rdap.verisign.com/com/v1/',
    });
    expect(await lookupWhois('example.com')).toBeNull();
    expect(whoisDomain).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', () => lookupRdap.mockRejectedValue(new Error('Timeout'))],
    [
      'knows no server for the TLD',
      () => lookupRdap.mockResolvedValue({ status: 'unsupported' }),
    ],
  ])('shows the WHOIS answer when RDAP %s', async (_, rdap) => {
    rdap();
    verisignWhois();
    expect(await lookupWhois('example.com')).toEqual({
      source: 'whois',
      responses: [['whois.verisign-grs.com', 'Domain Name: EXAMPLE.COM']],
    });
  });

  it('has nothing to show when WHOIS answers without any text', async () => {
    whoisDomain.mockResolvedValue({ 'whois.example': { __raw: '' } });
    expect(await lookupWhois('example.com')).toBeNull();
  });

  it('fails retryably when every WHOIS server errored', async () => {
    // whoiser resolves socket errors and timeouts instead of rejecting.
    whoisDomain.mockResolvedValue({ 'whois.example': { error: 'Timeout' } });
    const lookup = lookupWhois('example.com');
    await expect(lookup).rejects.toBeInstanceOf(UserFacingError);
    await expect(lookup).rejects.toMatchObject({
      payload: { title: 'WHOIS lookup failed', retryable: true },
    });
  });

  it('says the registry is rate limiting when RDAP answers 429 and WHOIS has nothing', async () => {
    lookupRdap.mockRejectedValue(new RdapRateLimitError('HTTP 429'));
    whoisDomain.mockRejectedValue(
      new Error('TLD for "example.tools" not supported'),
    );
    await expect(lookupWhois('example.tools')).rejects.toMatchObject({
      payload: { title: 'The registry is rate limiting us', retryable: true },
    });
  });

  it('says there is no data source, without a retry, for a TLD with no RDAP or WHOIS server', async () => {
    whoisDomain.mockRejectedValue(
      new Error('TLD for "example.gr" not supported'),
    );
    await expect(lookupWhois('example.gr')).rejects.toMatchObject({
      payload: { title: 'No registration data for this TLD', retryable: false },
    });
  });

  it('fails retryably when RDAP fails and the TLD has no WHOIS server', async () => {
    lookupRdap.mockRejectedValue(new Error('HTTP 503'));
    whoisDomain.mockRejectedValue(
      new Error('TLD for "example.tools" not supported'),
    );
    await expect(lookupWhois('example.tools')).rejects.toMatchObject({
      payload: { title: 'WHOIS lookup failed', retryable: true },
    });
  });
});

describe('getWhoisOutcome', () => {
  it('reads the registry’s fields from an RDAP answer without asking WHOIS', async () => {
    verisignRdap();
    expect(await getWhoisOutcome('www.google.com')).toEqual({
      status: 'registered',
      registrar: 'MarkMonitor Inc.',
      createdAt: '1997-09-15',
      dnssec: 'unsigned',
    });
    expect(lookupRdap).toHaveBeenCalledExactlyOnceWith('google.com');
    expect(whoisDomain).not.toHaveBeenCalled();
  });

  it('reads a signed delegation from an RDAP answer', async () => {
    lookupRdap.mockResolvedValue({
      status: 'found',
      server: 'https://rdap.verisign.com/net/v1/',
      domain: {
        objectClassName: 'domain',
        secureDNS: { delegationSigned: true },
      },
    });
    expect(await getWhoisOutcome('cloudflare.net')).toMatchObject({
      dnssec: 'signedDelegation',
    });
  });

  it('names a registrar an RDAP answer lists by its organization', async () => {
    // .ch and .li give the registrar no "fn".
    lookupRdap.mockResolvedValue({
      status: 'found',
      server: 'https://rdap.nic.ch/',
      domain: {
        objectClassName: 'domain',
        entities: [
          {
            roles: ['registrar'],
            vcardArray: ['vcard', [['org', {}, 'text', 'MarkMonitor']]],
          },
        ],
      },
    });
    expect(await getWhoisOutcome('google.ch')).toMatchObject({
      registrar: 'MarkMonitor',
    });
  });

  it('leaves out what an RDAP answer does not list', async () => {
    // DENIC names no registrar, registration date or DNSSEC state.
    lookupRdap.mockResolvedValue({
      status: 'found',
      server: 'https://rdap.denic.de/',
      domain: {
        objectClassName: 'domain',
        ldhName: 'google.de',
        events: [
          {
            eventAction: 'last changed',
            eventDate: '2018-03-12T21:44:25+01:00',
          },
        ],
        entities: [],
      },
    });
    expect(await getWhoisOutcome('google.de')).toEqual({
      status: 'registered',
      registrar: null,
      createdAt: null,
      dnssec: null,
    });
  });

  it('is unregistered for a name RDAP does not know, without asking WHOIS', async () => {
    lookupRdap.mockResolvedValue({
      status: 'not-found',
      server: 'https://rdap.verisign.com/com/v1/',
    });
    expect(await getWhoisOutcome('example.com')).toEqual({
      status: 'unregistered',
    });
    expect(whoisDomain).not.toHaveBeenCalled();
  });

  it('falls back to WHOIS when RDAP fails', async () => {
    lookupRdap.mockRejectedValue(new Error('Timeout'));
    verisignWhois();
    expect(await getWhoisOutcome('example.com')).toEqual({
      status: 'registered',
      registrar: 'Example Registrar, Inc.',
      createdAt: null,
      dnssec: null,
    });
    expect(whoisDomain).toHaveBeenCalledWith('example.com', expect.anything());
  });

  it('is unknown when RDAP and WHOIS both fail', async () => {
    lookupRdap.mockRejectedValue(new Error('Timeout'));
    whoisDomain.mockRejectedValue(new Error('Timeout'));
    expect(await getWhoisOutcome('example.com')).toEqual({
      status: 'unknown',
      reason: 'failed',
    });
  });

  it.each([
    [
      'rate-limited',
      'RDAP answers 429',
      () => lookupRdap.mockRejectedValue(new RdapRateLimitError('HTTP 429')),
    ],
    [
      'no-source',
      'no RDAP server is known',
      () => lookupRdap.mockResolvedValue({ status: 'unsupported' }),
    ],
  ])(
    'is unknown for the reason %s when %s and the TLD has no WHOIS server',
    async (reason, _, rdap) => {
      rdap();
      whoisDomain.mockRejectedValue(
        new Error('TLD for "example.tools" not supported'),
      );
      expect(await getWhoisOutcome('example.tools')).toEqual({
        status: 'unknown',
        reason,
      });
    },
  );
});
