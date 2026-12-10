import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Whois from './whois';
import { RdapRecord } from './rdap-record';
import { lookupRegistration, lookupRegistrationData } from './registration';

const { lookupRdap, getWhoisOutcome, lookupWhois } = vi.hoisted(() => ({
  lookupRdap: vi.fn(),
  getWhoisOutcome: vi.fn(),
  lookupWhois: vi.fn(),
}));
vi.mock('./rdap', () => ({ lookupRdap }));
vi.mock('./whois', async (importOriginal) => ({
  ...(await importOriginal<typeof Whois>()),
  getWhoisOutcome,
  lookupWhois,
}));

beforeEach(() => vi.resetAllMocks());

describe('lookupRegistration', () => {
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
    expect(await lookupRegistration('www.google.com')).toEqual({
      status: 'registered',
      registrar: 'MarkMonitor Inc.',
      createdAt: '1997-09-15',
      dnssec: 'unsigned',
    });
    expect(lookupRdap).toHaveBeenCalledExactlyOnceWith('google.com');
    expect(getWhoisOutcome).not.toHaveBeenCalled();
  });

  it.each([
    ['2020-06-01T00:00:00+02:00', '2020-06-01'],
    ['1997-09-15T22:00:00-05:00', '1997-09-15'],
  ])('keeps the day the registry wrote in %s', async (eventDate, createdAt) => {
    lookupRdap.mockResolvedValue({
      status: 'found',
      record: new RdapRecord({
        objectClassName: 'domain',
        events: [{ eventAction: 'registration', eventDate }],
      }),
    });
    expect(await lookupRegistration('example.com')).toMatchObject({
      createdAt,
    });
  });

  it('is registered with null fields for an RDAP answer that lists none', async () => {
    lookupRdap.mockResolvedValue({
      status: 'found',
      record: new RdapRecord({ objectClassName: 'domain' }),
    });
    expect(await lookupRegistration('google.de')).toEqual({
      status: 'registered',
      registrar: null,
      createdAt: null,
      dnssec: null,
    });
  });

  it('is registered with null fields, not a failed request, for a malformed RDAP answer', async () => {
    lookupRdap.mockResolvedValue({
      status: 'found',
      record: new RdapRecord({
        objectClassName: 'domain',
        events: [null],
        entities: [{ roles: ['registrar'], vcardArray: ['vcard', null] }],
      }),
    });
    expect(await lookupRegistration('example.com')).toEqual({
      status: 'registered',
      registrar: null,
      createdAt: null,
      dnssec: null,
    });
  });

  it('is unregistered for a name RDAP does not know, without asking WHOIS', async () => {
    lookupRdap.mockResolvedValue({ status: 'not-found' });
    expect(await lookupRegistration('example.com')).toEqual({
      status: 'unregistered',
    });
    expect(getWhoisOutcome).not.toHaveBeenCalled();
  });

  it.each(['unsupported', 'failed', 'rate-limited'])(
    'answers from WHOIS when RDAP is %s',
    async (status) => {
      lookupRdap.mockResolvedValue({ status });
      getWhoisOutcome.mockResolvedValue({ status: 'unregistered' });
      expect(await lookupRegistration('www.example.com')).toEqual({
        status: 'unregistered',
      });
      expect(getWhoisOutcome).toHaveBeenCalledExactlyOnceWith(
        'www.example.com',
      );
    },
  );

  it.each([
    // A rate limit is worth a later try whatever WHOIS said.
    ['rate-limited', 'rate-limited', 'unsupported'],
    ['rate-limited', 'rate-limited', 'unknown'],
    ['no-source', 'unsupported', 'unsupported'],
    // A server exists on one side, so a later try can work.
    ['failed', 'failed', 'unsupported'],
    ['failed', 'unsupported', 'unknown'],
  ])(
    'is unknown for the reason %s when RDAP is %s and WHOIS is %s',
    async (reason, rdap, whois) => {
      lookupRdap.mockResolvedValue({ status: rdap });
      getWhoisOutcome.mockResolvedValue({ status: whois });
      expect(await lookupRegistration('example.com')).toEqual({
        status: 'unknown',
        reason,
      });
    },
  );
});

describe('lookupRegistrationData', () => {
  it('passes on the RDAP record and its server, without asking WHOIS', async () => {
    const record = new RdapRecord({ objectClassName: 'domain' });
    lookupRdap.mockResolvedValue({
      status: 'found',
      server: 'rdap.verisign.com',
      record,
    });
    expect(await lookupRegistrationData('example.com')).toEqual({
      source: 'rdap',
      server: 'rdap.verisign.com',
      record,
    });
    expect(lookupWhois).not.toHaveBeenCalled();
  });

  it('has nothing to show for a name RDAP does not know, without asking WHOIS', async () => {
    lookupRdap.mockResolvedValue({ status: 'not-found' });
    expect(await lookupRegistrationData('example.com')).toBeNull();
    expect(lookupWhois).not.toHaveBeenCalled();
  });

  it.each(['unsupported', 'failed', 'rate-limited'])(
    'shows the WHOIS text for the whole name, not its base domain, when RDAP is %s',
    async (status) => {
      lookupRdap.mockResolvedValue({ status });
      lookupWhois.mockResolvedValue([
        ['whois.verisign-grs.com', 'Domain Name: EXAMPLE.COM'],
      ]);
      expect(await lookupRegistrationData('www.example.com')).toEqual({
        source: 'whois',
        responses: [['whois.verisign-grs.com', 'Domain Name: EXAMPLE.COM']],
      });
      expect(lookupRdap).toHaveBeenCalledExactlyOnceWith('www.example.com');
      expect(lookupWhois).toHaveBeenCalledExactlyOnceWith('www.example.com');
    },
  );

  it('has nothing to show when RDAP has no server and no WHOIS server sent any text', async () => {
    lookupRdap.mockResolvedValue({ status: 'unsupported' });
    lookupWhois.mockResolvedValue([]);
    expect(await lookupRegistrationData('example.com')).toBeNull();
  });

  it.each([
    ['The registry is rate limiting us', 'rate-limited'],
    ['WHOIS lookup failed', 'failed'],
  ])(
    'fails retryably with "%s", not as not found, when RDAP is %s and WHOIS sent no text',
    async (title, status) => {
      lookupRdap.mockResolvedValue({ status });
      lookupWhois.mockResolvedValue([]);
      await expect(lookupRegistrationData('example.com')).rejects.toMatchObject(
        { payload: { title, retryable: true } },
      );
    },
  );

  it.each([
    // A rate limit is worth a later try whatever WHOIS said.
    [
      'The registry is rate limiting us',
      true,
      'rate-limited',
      'TLD for "example.tools" not supported',
    ],
    [
      'No registration data for this TLD',
      false,
      'unsupported',
      'TLD for "example.gr" not supported',
    ],
    // A server exists on one side, so a later try can work.
    [
      'WHOIS lookup failed',
      true,
      'failed',
      'TLD for "example.tools" not supported',
    ],
    ['WHOIS lookup failed', true, 'unsupported', 'TLD "jp" not found'],
    ['WHOIS lookup failed', true, 'unsupported', 'No WHOIS server answered'],
  ])(
    'fails with "%s" (retryable: %s) when RDAP is %s and WHOIS rejects with %s',
    async (title, retryable, status, message) => {
      const cause = new Error(message);
      lookupRdap.mockResolvedValue({ status });
      lookupWhois.mockRejectedValue(cause);
      await expect(lookupRegistrationData('example.com')).rejects.toMatchObject(
        { payload: { title, retryable }, cause },
      );
    },
  );

  it('shows the WHOIS text without asking RDAP when WHOIS is forced', async () => {
    lookupWhois.mockResolvedValue([
      ['whois.verisign-grs.com', 'Domain Name: EXAMPLE.COM'],
    ]);
    expect(await lookupRegistrationData('example.com', 'whois')).toEqual({
      source: 'whois',
      responses: [['whois.verisign-grs.com', 'Domain Name: EXAMPLE.COM']],
    });
    expect(lookupRdap).not.toHaveBeenCalled();
  });

  it('asks RDAP and WHOIS about a name with a root dot as the name without it', async () => {
    lookupRdap.mockResolvedValue({ status: 'unsupported' });
    lookupWhois.mockResolvedValue([]);
    await lookupRegistrationData('www.example.com.');
    await lookupRegistrationData('www.example.com.', 'whois');
    expect(lookupRdap.mock.calls).toEqual([['www.example.com']]);
    expect(lookupWhois.mock.calls).toEqual([
      ['www.example.com'],
      ['www.example.com'],
    ]);
  });

  it('has nothing to show when WHOIS is forced and no server sent any text', async () => {
    lookupWhois.mockResolvedValue([]);
    expect(await lookupRegistrationData('example.com', 'whois')).toBeNull();
  });

  it.each([
    // RDAP may still know the TLD, so the error does not rule out all data.
    [
      'No WHOIS server for this TLD',
      false,
      'TLD for "example.tools" not supported',
    ],
    ['WHOIS lookup failed', true, 'No WHOIS server answered'],
  ])(
    'fails with "%s" (retryable: %s) when WHOIS is forced and rejects with %s',
    async (title, retryable, message) => {
      const cause = new Error(message);
      lookupWhois.mockRejectedValue(cause);
      await expect(
        lookupRegistrationData('example.com', 'whois'),
      ).rejects.toMatchObject({ payload: { title, retryable }, cause });
    },
  );
});
