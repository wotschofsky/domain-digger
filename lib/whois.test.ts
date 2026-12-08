import type * as Whoiser from 'whoiser';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  it('shows the RDAP answer as WHOIS-style lines without asking WHOIS', async () => {
    verisignRdap();
    expect(await lookupWhois('google.com')).toEqual([
      [
        'rdap.verisign.com',
        'Domain Name: GOOGLE.COM\nCreation Date: 1997-09-15T04:00:00Z\nRegistry Expiry Date: 2028-09-14T04:00:00Z\nRegistrar: MarkMonitor Inc.\nRegistrar Abuse Contact Phone: +1.2086851750\nDNSSEC: unsigned',
      ],
    ]);
    expect(whoisDomain).not.toHaveBeenCalled();
  });

  it('has nothing to show for a name RDAP does not know, without asking WHOIS', async () => {
    lookupRdap.mockResolvedValue({
      status: 'not-found',
      server: 'https://rdap.verisign.com/com/v1/',
    });
    expect(await lookupWhois('example.com')).toEqual([]);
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
    expect(await lookupWhois('example.com')).toEqual([
      ['whois.verisign-grs.com', 'Domain Name: EXAMPLE.COM'],
    ]);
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
    expect(await getWhoisOutcome('example.com')).toEqual({ status: 'unknown' });
  });
});
