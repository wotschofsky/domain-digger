import isIP from 'validator/lib/isIP';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getIpDetails,
  getIpDnsName,
  getIpProviders,
  getIpv4DnsName,
  getIpv6DnsName,
  lookupReverse,
  normalizeIpEnding,
} from './ips';

describe('getIpv4DnsName', () => {
  // No trailing root dot: these are DNS query inputs, not master-file names.
  it('builds the in-addr.arpa name of an IPv4 address', () => {
    expect(getIpv4DnsName('8.8.8.8')).toBe('8.8.8.8.in-addr.arpa');
  });

  it('reverses the octet order', () => {
    expect(getIpv4DnsName('192.0.2.1')).toBe('1.2.0.192.in-addr.arpa');
  });
});

describe('getIpv6DnsName', () => {
  // No trailing root dot: these are DNS query inputs, not master-file names.
  it('builds the ip6.arpa name of a compressed IPv6 address', () => {
    expect(getIpv6DnsName('2001:db8::1')).toBe(
      '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
    );
  });

  it('lowercases uppercase hex digits in the reverse labels', () => {
    expect(getIpv6DnsName('2001:DB8::1')).toBe(
      '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
    );
  });

  it('builds the ip6.arpa name of a fully expanded IPv6 address', () => {
    expect(getIpv6DnsName('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe(
      '4.3.3.7.0.7.3.0.e.2.a.8.0.0.0.0.0.0.0.0.3.a.5.8.8.b.d.0.1.0.0.2.ip6.arpa',
    );
  });

  it('pads short hextets of an uncompressed IPv6 address', () => {
    expect(getIpv6DnsName('2001:db8:1:2:3:4:5:6')).toBe(
      '6.0.0.0.5.0.0.0.4.0.0.0.3.0.0.0.2.0.0.0.1.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
    );
  });

  it('expands a :: that stands for exactly one zero hextet', () => {
    expect(getIpv6DnsName('2001:db8:0:1::2:3:4')).toBe(
      '4.0.0.0.3.0.0.0.2.0.0.0.0.0.0.0.1.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
    );
  });

  it('converts the dotted tail of an IPv4-mapped address to hextets', () => {
    expect(getIpv6DnsName('::ffff:192.0.2.128')).toBe(
      '0.8.2.0.0.0.0.c.f.f.f.f.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.ip6.arpa',
    );
  });

  it('converts the dotted tail of an IPv4-embedded address to hextets', () => {
    expect(getIpv6DnsName('2001:db8::192.0.2.33')).toBe(
      '1.2.2.0.0.0.0.c.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
    );
  });

  it('expands "::" to all-zero hextets', () => {
    expect(getIpv6DnsName('::')).toBe(
      '0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.ip6.arpa',
    );
  });

  it('expands a leading "::"', () => {
    expect(getIpv6DnsName('::1')).toBe(
      '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.ip6.arpa',
    );
  });

  it('expands a trailing "::"', () => {
    expect(getIpv6DnsName('2001:db8::')).toBe(
      '0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
    );
  });

  it('produces exactly 32 hex nibbles for all-hex IPv6 addresses, compressed or full', () => {
    const inputs = [
      '2001:db8::1',
      '::',
      '::1',
      '2001:db8::',
      '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
      'fe80::250:56ff:fe97:2b82',
      'abcd:ef01::3456:7890',
    ];

    for (const ip of inputs) {
      expect(isIP(ip), `precondition: ${ip} is a valid IP`).toBe(true);

      const name = getIpv6DnsName(ip);
      expect(name.endsWith('.ip6.arpa'), `${ip} -> ${name}`).toBe(true);

      const nibbles = name.slice(0, -'.ip6.arpa'.length).split('.');
      expect(nibbles.length, `${ip} -> ${name}`).toBe(32);

      for (const nibble of nibbles) {
        expect(nibble, `${ip} -> ${name}`).toMatch(/^[0-9a-f]$/);
      }
    }
  });
});

describe('getIpDnsName', () => {
  it('routes an IPv4 address to its in-addr.arpa name', () => {
    expect(getIpDnsName('8.8.8.8')).toBe('8.8.8.8.in-addr.arpa');
  });

  it('reverses the octets of an IPv4 address', () => {
    expect(getIpDnsName('192.0.2.1')).toBe('1.2.0.192.in-addr.arpa');
  });

  it('routes an IPv6 address to its ip6.arpa name', () => {
    expect(getIpDnsName('2001:db8::1')).toBe(
      '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
    );
  });
});

describe('getIpDetails', () => {
  it('rejects input that is not an IP address', async () => {
    await expect(getIpDetails('not-an-ip')).rejects.toThrow(
      /Invalid IP address/,
    );

    await expect(getIpDetails('../../../etc/passwd')).rejects.toThrow(
      /Invalid IP address/,
    );

    await expect(getIpDetails('999.999.999.999')).rejects.toThrow(
      /Invalid IP address/,
    );
  });
});

describe('getIpDetails failure reporting', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['private range', '192.168.1.1'],
    ['reserved range', '0.0.0.0'],
    ['invalid query', '1.1.1.1'],
  ])(
    'fails the lookup when ip-api answers HTTP 200 with status "fail": %s',
    async (message, ip) => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ status: 'fail', message }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      await expect(getIpDetails(ip)).rejects.toThrow(
        /Couldn't look up this IP address/,
      );
    },
  );

  it('returns the details of a successful lookup', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'success',
          country: 'Netherlands',
          city: 'Amsterdam',
          isp: 'Example ISP',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(getIpDetails('8.8.8.8')).resolves.toMatchObject({
      country: 'Netherlands',
      city: 'Amsterdam',
    });
  });
});

describe('lookupReverse', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('returns only PTR hostnames through the uncached Cloudflare resolver', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        Status: 0,
        Answer: [
          {
            name: '8.8.8.8.in-addr.arpa',
            type: 5,
            TTL: 30,
            data: 'alias.example.',
          },
          { name: 'alias.example', type: 12, TTL: 300, data: 'dns.google.' },
          {
            name: 'alias.example',
            type: 12,
            TTL: 300,
            data: 'another.dns.google',
          },
        ],
      }),
    );

    expect(await lookupReverse('8.8.8.8')).toEqual([
      'dns.google',
      'another.dns.google',
    ]);

    expect(fetchMock).toHaveBeenCalledWith(
      new URL(
        'https://cloudflare-dns.com/dns-query?name=8.8.8.8.in-addr.arpa&type=PTR',
      ),
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it.each([{ Status: 0 }, { Status: 3 }, { Status: 2 }])(
    'returns no hostnames for a DNS response without answers: %j',
    async (body) => {
      fetchMock.mockResolvedValue(Response.json(body));
      expect(await lookupReverse('8.8.4.4')).toEqual([]);
    },
  );

  it('preserves resolver errors for failed HTTP responses', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 503,
        statusText: 'Service Unavailable',
      }),
    );

    await expect(lookupReverse('8.8.4.4')).rejects.toMatchObject({
      payload: { title: 'DNS resolver is unavailable', retryable: true },
    });
  });

  it('wraps network failures in a user-facing error', async () => {
    const error = new Error('Connection failed');
    fetchMock.mockRejectedValue(error);

    await expect(lookupReverse('8.8.4.4')).rejects.toMatchObject({
      payload: { title: "Couldn't reach Cloudflare DNS", retryable: true },
      cause: error,
    });
  });

  it('rejects malformed DNS data instead of returning an invalid hostname', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        Status: 0,
        Answer: [
          { name: '8.8.4.4.in-addr.arpa', type: 12, TTL: 300, data: null },
        ],
      }),
    );

    await expect(lookupReverse('8.8.4.4')).rejects.toThrow();
  });

  it('rejects invalid IP addresses before starting a DNS lookup', async () => {
    await expect(lookupReverse('not-an-ip')).rejects.toThrow(
      'Invalid IP address',
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('normalizeIpEnding', () => {
  it('zeroes the last octet of an IPv4 address', () => {
    expect(normalizeIpEnding('192.168.1.254')).toBe('192.168.1.0');
    expect(normalizeIpEnding('10.0.0.1')).toBe('10.0.0.0');
  });

  it('zeroes the last group of an IPv6 address', () => {
    expect(normalizeIpEnding('fe80::250:56ff:fe97:2b82')).toBe(
      'fe80::250:56ff:fe97:0',
    );

    expect(normalizeIpEnding('2001:db8::1428:57ab')).toBe('2001:db8::1428:0');
  });

  it('leaves an explicit final 0 octet or group unchanged', () => {
    expect(normalizeIpEnding('192.168.1.0')).toBe('192.168.1.0');
    expect(normalizeIpEnding('2001:db8::1428:0')).toBe('2001:db8::1428:0');
  });

  it('gives a trailing "::" the same key as "::0"', () => {
    expect(normalizeIpEnding('2001:db8::')).toBe(
      normalizeIpEnding('2001:db8::0'),
    );

    expect(normalizeIpEnding('fe80::')).toBe(normalizeIpEnding('fe80::0'));
    expect(normalizeIpEnding('::')).toBe(normalizeIpEnding('::0'));
  });

  it('zeroes the last segment by pattern alone, without validating the address', () => {
    expect(normalizeIpEnding('999.999.999.999')).toBe('999.999.999.0');
    expect(normalizeIpEnding('abcd:ef01::3456:7890')).toBe('abcd:ef01::3456:0');
  });

  it('keeps an IP address valid when its last octet or group is written out', () => {
    const inputs = [
      '192.168.1.254',
      '10.0.0.1',
      '8.8.8.8',
      'fe80::250:56ff:fe97:2b82',
      '2001:db8::1428:57ab',
      'abcd:ef01::3456:7890',
      '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
      '::1',
    ];

    for (const ip of inputs) {
      expect(isIP(ip), `precondition: ${ip} is a valid IP`).toBe(true);

      const normalized = normalizeIpEnding(ip);
      expect(isIP(normalized), `${ip} -> ${normalized}`).toBe(true);
    }
  });
});

describe('getIpProviders', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps successful networks and retries only the failed network', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ org: 'One', isp: 'One' }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ org: 'Two', isp: 'ISP' }));
    vi.stubGlobal('fetch', fetchMock);

    const ips = ['192.0.2.1', '198.51.100.1', '192.0.2.2'];
    expect(await Promise.all(ips.map(getIpProviders))).toEqual([
      ['One'],
      [],
      ['One'],
    ]);
    expect(await getIpProviders('192.0.2.2')).toEqual(['One']);
    expect(await getIpProviders('198.51.100.2')).toEqual(['Two', 'ISP']);
    expect(fetchMock.mock.calls.flat()).toEqual([
      'http://ip-api.com/json/192.0.2.0',
      'http://ip-api.com/json/198.51.100.0',
      'http://ip-api.com/json/198.51.100.0',
    ]);
  });

  it('evicts the oldest network after 1024 entries', async () => {
    const fetchMock = vi.fn(async () => Response.json({ org: 'One' }));
    vi.stubGlobal('fetch', fetchMock);
    const ips = Array.from(
      { length: 1025 },
      (_, i) => `2001:db8:${i.toString(16)}::1`,
    );
    await Promise.all(ips.map(getIpProviders));
    await getIpProviders(ips[1]);
    expect(fetchMock).toHaveBeenCalledTimes(1025);
    await getIpProviders(ips[0]);
    expect(fetchMock).toHaveBeenCalledTimes(1026);
  });
});
