// @vitest-environment node
import type { Answer, DecodedPacket } from 'dns-packet';
import { describe, expect, it, vi } from 'vitest';

import { UserFacingError } from '../user-facing-error';
import {
  type AuthoritativeRequest,
  AuthoritativeResolver,
  type AuthoritativeUdpTransport,
} from './authoritative';
import type { RecordType } from './base';

const buildReply = (
  name: string,
  type: RecordType,
  answers: Answer[] = [],
): DecodedPacket =>
  ({
    type: 'response',
    id: 1,
    questions: [{ name, type }],
    answers,
    authorities: [],
    additionals: [],
    rcode: 'NOERROR',
    flag_aa: true,
  }) as unknown as DecodedPacket;

// Authoritative NODATA carrying the zone's SOA and NS (RFC 2308 type 1).
const buildNodata = (
  name: string,
  type: RecordType,
  zone: string,
  host: string,
) =>
  ({
    ...buildReply(name, type),
    authorities: [
      {
        name: zone,
        type: 'SOA',
        ttl: 300,
        data: {
          mname: host,
          rname: `hostmaster.${zone}`,
          serial: 1,
          refresh: 300,
          retry: 300,
          expire: 300,
          minimum: 300,
        },
      },
      { name: zone, type: 'NS', ttl: 300, data: host },
    ],
  }) as DecodedPacket;

const buildAddress = (name: string, data = '203.0.113.10'): Answer => ({
  name,
  type: 'A',
  ttl: 300,
  data,
});

const buildReferral = (
  name: string,
  type: RecordType,
  zone: string,
  hosts: string[],
  ips: string[] = [],
): DecodedPacket => ({
  ...buildReply(name, type),
  flag_aa: false,
  authorities: hosts.map((host) => ({
    name: zone,
    type: 'NS',
    ttl: 300,
    data: host,
  })),
  additionals: ips.map((ip, i) => buildAddress(hosts[i], ip)),
});

describe('AuthoritativeResolver walk bounds', () => {
  it('does not carry a transient transport failure into the next top-level walk', async () => {
    let available = false;

    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType }) => {
        if (!available) throw new Error('temporary transport failure');
        return buildReply(domain, recordType, [buildAddress(domain)]);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveRecordType('example.com', 'A'),
    ).rejects.toBeInstanceOf(UserFacingError);

    available = true;

    await expect(
      resolver.resolveRecordType('example.com', 'A'),
    ).resolves.toMatchObject({
      records: [expect.objectContaining({ data: '203.0.113.10' })],
    });

    // Two attempts in the first walk, one in the second.
    expect(udpTransport).toHaveBeenCalledTimes(3);
  });

  it('stops self-referrals and still tries the healthy sibling', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['ns1.example.net', 'ns2.example.net'],
            ['8.8.8.8', '9.9.9.9'],
          );

        if (nameserver === '8.8.8.8')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['ns1.example.net'],
            ['8.8.8.8'],
          );

        return buildReply(domain, recordType, [buildAddress(domain)]);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    const result = await resolver.resolveRecordType('www.example.com', 'A');

    expect(result.records[0].data).toBe('203.0.113.10');
    expect(result.trace.join('\n')).toMatch(/referral loop/i);
    expect(udpTransport).toHaveBeenCalledTimes(3);
  });

  it('stops a circular glueless dependency before it starves a slower sibling', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        await new Promise((resolve) => setTimeout(resolve, 20));

        if (nameserver === '192.0.2.1') {
          if (domain.endsWith('.c.test'))
            return buildReferral(
              domain,
              recordType,
              'c.test',
              ['ns.c.test'],
              ['8.8.4.1'],
            );

          // a.test and b.test name each other's servers, without glue.
          if (domain.endsWith('.b.test'))
            return buildReferral(domain, recordType, 'b.test', [
              'ns1.a.test',
              'ns2.a.test',
            ]);

          return buildReferral(domain, recordType, 'a.test', [
            'ns1.b.test',
            'ns2.b.test',
            'h.deep.c.test',
          ]);
        }

        // The healthy NS needs more round trips than the cycle takes to warm.
        if (nameserver === '8.8.4.1')
          return buildReferral(
            domain,
            recordType,
            'deep.c.test',
            ['ns.deep.c.test'],
            ['8.8.4.2'],
          );

        if (nameserver === '8.8.4.2')
          return buildReply(domain, recordType, [
            buildAddress(domain, '8.8.8.8'),
          ]);

        if (nameserver === '9.9.9.9')
          return buildReply(domain, recordType, [
            buildAddress(domain, '8.8.8.8'),
          ]);

        return buildReply(domain, recordType, [
          buildAddress(
            domain,
            domain.startsWith('www.') ? '203.0.113.10' : '9.9.9.9',
          ),
        ]);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveRecordType('www.a.test', 'A'),
    ).resolves.toMatchObject({
      records: [expect.objectContaining({ data: '203.0.113.10' })],
    });
  });

  it('stops a circular glueless dependency reached through several roots', async () => {
    const roots = ['192.0.2.1', '192.0.2.2', '192.0.2.3', '192.0.2.4'];

    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        await new Promise((resolve) => setTimeout(resolve, 5));

        if (roots.includes(nameserver)) {
          if (domain.endsWith('.c.test'))
            return buildReferral(
              domain,
              recordType,
              'c.test',
              ['ns.c.test'],
              ['8.8.4.1'],
            );

          // a.test and b.test name each other's servers, without glue.
          if (domain.endsWith('.b.test'))
            return buildReferral(domain, recordType, 'b.test', [
              'ns1.a.test',
              'ns2.a.test',
            ]);

          return buildReferral(domain, recordType, 'a.test', [
            'ns1.b.test',
            'ns2.b.test',
            'h.x3.x2.x1.c.test',
          ]);
        }

        // The healthy NS sits four referrals below c.test.
        const hop = Number(nameserver.split('.')[3]);

        if (nameserver.startsWith('8.8.4.') && hop < 4) {
          const zone = domain
            .split('.')
            .slice(-(2 + hop))
            .join('.');

          return buildReferral(
            domain,
            recordType,
            zone,
            [`ns.${zone}`],
            [`8.8.4.${hop + 1}`],
          );
        }

        return buildReply(domain, recordType, [
          buildAddress(
            domain,
            nameserver === '8.8.4.4' ? '9.9.9.9' : undefined,
          ),
        ]);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => roots,
    });

    await expect(
      resolver.resolveRecordType('www.a.test', 'A'),
    ).resolves.toMatchObject({
      records: [expect.objectContaining({ data: '203.0.113.10' })],
    });
  });

  it('treats authoritative negative answers with SOA and NS as terminal', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['ns1.example.net'],
            ['8.8.8.8'],
          );

        return buildNodata(
          domain,
          recordType,
          'example.com',
          'ns1.example.net',
        );
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveRecordType('www.example.com', 'AAAA'),
    ).resolves.toMatchObject({ records: [] });

    expect(udpTransport).toHaveBeenCalledTimes(2);
  });

  it('tries a sibling when a lame server answers from a zone above the cut', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'sub.example.com',
            ['c.example.net', 'd.example.net'],
            ['8.8.8.8', '9.9.9.9'],
          );

        // Lame for sub.example.com, authoritative only for its parent.
        if (nameserver === '8.8.8.8')
          return buildNodata(
            domain,
            recordType,
            'example.com',
            'c.example.net',
          );

        return buildReply(domain, recordType, [buildAddress(domain)]);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveRecordType('www.sub.example.com', 'A'),
    ).resolves.toMatchObject({ records: [{ data: '203.0.113.10' }] });
  });

  it('follows a referral beside a denial from an unrelated zone', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['p1.example.net'],
            ['8.8.8.8'],
          );

        // The SOA's zone does not hold the queried name; the NS do.
        if (nameserver === '8.8.8.8') {
          const denial = buildNodata(
            domain,
            recordType,
            'other.example.com',
            'p1.example.net',
          );

          return {
            ...denial,
            authorities: [
              denial.authorities![0],
              {
                name: 'sub.example.com',
                type: 'NS',
                ttl: 300,
                data: 'c.example.net',
              },
            ],
            additionals: [buildAddress('c.example.net', '1.1.1.1')],
          } as DecodedPacket;
        }

        return buildReply(domain, recordType, [buildAddress(domain)]);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveRecordType('www.sub.example.com', 'A'),
    ).resolves.toMatchObject({
      records: [expect.objectContaining({ data: '203.0.113.10' })],
    });
  });

  it('asks a sibling parent for DS when another refers it to the child apex', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['p1.example.net', 'p2.example.net'],
            ['8.8.8.8', '9.9.9.9'],
          );

        // A DS-unaware parent server refers the query to the child.
        if (nameserver === '8.8.8.8')
          return buildReferral(
            domain,
            recordType,
            'sub.example.com',
            ['ns1.example.org'],
            ['1.1.1.1'],
          );

        if (nameserver === '9.9.9.9')
          return buildReply(domain, recordType, [
            {
              name: domain,
              type: 'DS',
              ttl: 300,
              data: {
                keyTag: 1,
                algorithm: 13,
                digestType: 2,
                digest: Buffer.from('ab', 'hex'),
              },
            },
          ]);

        // The child apex answers its own DS with NODATA.
        return buildNodata(
          domain,
          recordType,
          'sub.example.com',
          'ns1.example.org',
        );
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveAnswers('sub.example.com', 'DS'),
    ).resolves.toMatchObject({
      answers: [expect.objectContaining({ type: 'DS' })],
      zone: 'example.com',
    });
  });

  it('asks a sibling parent for DS when another answers it from the child zone', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['p1.example.net', 'p2.example.net'],
            ['8.8.8.8', '9.9.9.9'],
          );

        // A DS-unaware parent server also hosting the child answers from it.
        if (nameserver === '8.8.8.8')
          return buildNodata(
            domain,
            recordType,
            'sub.example.com',
            'p1.example.net',
          );

        return buildReply(domain, recordType, [
          {
            name: domain,
            type: 'DS',
            ttl: 300,
            data: {
              keyTag: 1,
              algorithm: 13,
              digestType: 2,
              digest: Buffer.from('ab', 'hex'),
            },
          },
        ]);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveAnswers('sub.example.com', 'DS'),
    ).resolves.toMatchObject({
      answers: [expect.objectContaining({ type: 'DS' })],
      zone: 'example.com',
    });
  });

  it('keeps a spent step budget user-facing after a cached delegation fails', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        const layer = Number(domain.match(/layer(\d+)/)?.[1] ?? 0);

        if (nameserver === '192.0.2.1' && !layer)
          return buildReferral(
            domain,
            recordType,
            'evil.test',
            ['ns1.evil.test', 'ns2.evil.test'],
            ['8.8.8.8', '9.9.9.9'],
          );

        if (nameserver === '8.8.8.8' && recordType === 'A')
          return buildReply(domain, recordType, [buildAddress(domain)]);

        // A non-authoritative answer from the stale cached delegation must
        // not win just because the step budget ran out.
        if (nameserver === '9.9.9.9')
          return {
            ...buildReply(domain, recordType, [
              buildAddress(domain, '198.51.100.66'),
            ]),
            flag_aa: false,
          } as DecodedPacket;

        // Every further hop forks into four glueless NS names.
        return buildReferral(
          domain,
          recordType,
          domain,
          [1, 2, 3, 4].map((n) => `ns${n}.layer${layer + 1}.test`),
        );
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await resolver.resolveRecordType('www.evil.test', 'A');

    await expect(
      resolver.resolveRecordType('www.evil.test', 'TXT'),
    ).rejects.toBeInstanceOf(UserFacingError);
  });

  it('bounds processing when a small shared request graph forks exponentially', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType }) => {
        const layer = Number(domain.match(/layer(\d+)/)?.[1] ?? 0);

        if (layer === 10)
          return buildReply(domain, recordType, [
            buildAddress(domain, '8.8.8.8'),
          ]);

        return buildReferral(
          domain,
          recordType,
          domain,
          [1, 2, 3, 4].map((n) => `ns${n}.layer${layer + 1}.test`),
        );
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveRecordType('www.layer0.test', 'A'),
    ).rejects.toBeInstanceOf(Error);

    // Fewer than 50 distinct requests are needed; the separate traversal
    // guard must stop this graph even when the wire budget is not exhausted.
    expect(udpTransport.mock.calls.length).toBeLessThan(50);
  });

  it('counts a request once whatever the case of its name', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        if (nameserver !== '192.0.2.1')
          return buildReply(domain, recordType, [buildAddress(domain)]);

        if (/\.example\.net\.?$/i.test(domain))
          return buildReply(domain, recordType, [
            buildAddress(domain, '8.8.8.8'),
          ]);

        return buildReferral(domain, recordType, 'example.com', [
          'ns1.example.net',
          'NS1.Example.Net.',
        ]);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await resolver.resolveRecordType('www.example.com', 'A');

    // Root referral, one shared NS lookup, then the answer.
    expect(udpTransport).toHaveBeenCalledTimes(3);
  });

  it('counts shared glueless requests once without raising the 50-candidate budget', async () => {
    const listHosts = (suffix: string) =>
      [1, 2, 3, 4].map((n) => `ns${n}.${suffix}`);

    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1') {
          if (domain.endsWith('.registry.test'))
            return buildReply(domain, recordType, [
              buildAddress(domain, '8.8.8.8'),
            ]);

          if (domain.endsWith('.shared.test'))
            return buildReferral(
              domain,
              recordType,
              'shared.test',
              listHosts('registry.test'),
            );

          if (domain.endsWith('.provider.test'))
            return buildReferral(
              domain,
              recordType,
              'provider.test',
              listHosts('shared.test'),
            );

          return buildReferral(
            domain,
            recordType,
            'example.test',
            listHosts('provider.test'),
          );
        }

        return buildReply(domain, recordType, [
          buildAddress(
            domain,
            nameserver === '8.8.8.8'
              ? '9.9.9.9'
              : nameserver === '9.9.9.9'
                ? '1.1.1.1'
                : '203.0.113.10',
          ),
        ]);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveRecordType('www.example.test', 'A'),
    ).resolves.toMatchObject({
      records: [expect.objectContaining({ data: '203.0.113.10' })],
    });

    expect(udpTransport.mock.calls.length).toBeLessThanOrEqual(22);
  });
});

describe('AuthoritativeResolver transport fallbacks', () => {
  it("takes the first server's answer on its retry, not a sibling's broken referral", async () => {
    vi.useFakeTimers();

    try {
      let firstTries = 0;

      const udpTransport = vi.fn<AuthoritativeUdpTransport>(
        async ({ domain, recordType, nameserver }) => {
          if (nameserver === '192.0.2.1')
            return new Promise<DecodedPacket>((resolve, reject) =>
              ++firstTries === 1
                ? setTimeout(() => reject(new Error('timeout')), 1000)
                : setTimeout(
                    () =>
                      resolve(
                        buildReply(domain, recordType, [buildAddress(domain)]),
                      ),
                    500,
                  ),
            );

          if (nameserver === '192.0.2.2')
            return buildReferral(
              domain,
              recordType,
              'example.com',
              [1, 2, 3, 4].map((n) => `ns${n}.example.com`),
              [1, 2, 3, 4].map((n) => `8.8.4.${n}`),
            );

          return new Promise<DecodedPacket>(() => {});
        },
      );

      const resolver = new AuthoritativeResolver({
        udpTransport,
        rootServers: async () => ['192.0.2.1', '192.0.2.2'],
      });

      const result = resolver.resolveRecordType('www.example.com', 'A');
      await vi.advanceTimersByTimeAsync(1500);

      await expect(result).resolves.toMatchObject({
        records: [expect.objectContaining({ data: '203.0.113.10' })],
      });

      expect(
        udpTransport.mock.calls.map(([request]) => request.nameserver),
      ).toEqual(['192.0.2.1', '192.0.2.1']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives a DNSSEC query no plain-DNS retry when a server rejects EDNS', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType }) =>
        ({
          ...buildReply(domain, recordType),
          rcode: 'FORMERR',
        }) as DecodedPacket,
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      dnssecOk: true,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveRecordType('example.com', 'A'),
    ).rejects.toThrow();

    expect(
      udpTransport.mock.calls.map(([request]) => request.plainDns ?? false),
    ).toEqual([false]);
  });

  it.each(['FORMERR', 'NOTIMP'])(
    'asks again in plain DNS when a server rejects EDNS with %s',
    async (rcode) => {
      const udpTransport = vi.fn<AuthoritativeUdpTransport>(
        async ({ domain, recordType, plainDns }) =>
          plainDns
            ? buildReply(domain, recordType, [buildAddress(domain)])
            : ({
                ...buildReply(domain, recordType),
                rcode,
              } as DecodedPacket),
      );

      const resolver = new AuthoritativeResolver({
        udpTransport,
        rootServers: async () => ['192.0.2.1'],
      });

      await expect(
        resolver.resolveRecordType('example.com', 'A'),
      ).resolves.toMatchObject({
        records: [expect.objectContaining({ data: '203.0.113.10' })],
      });

      expect(
        udpTransport.mock.calls.map(([request]) => request.plainDns ?? false),
      ).toEqual([false, true]);
    },
  );

  it.each([
    [1, [false, true]],
    [0, [false]],
  ])(
    'asks again in plain DNS only for BADVERS (OPT extended RCODE %i)',
    async (extendedRcode, plainDnsPerCall) => {
      const udpTransport = vi.fn<AuthoritativeUdpTransport>(
        async ({ domain, recordType, plainDns }) =>
          plainDns
            ? buildReply(domain, recordType, [buildAddress(domain)])
            : // BADVERS is RCODE 16: the header's four bits read NOERROR and
              // the OPT record carries the upper bits.
              {
                ...buildReply(domain, recordType),
                additionals: [
                  {
                    type: 'OPT',
                    name: '.',
                    udpPayloadSize: 1232,
                    extendedRcode,
                    ednsVersion: 0,
                    flags: 0,
                    flag_do: false,
                    options: [],
                  },
                ],
              },
      );

      const resolver = new AuthoritativeResolver({
        udpTransport,
        rootServers: async () => ['192.0.2.1'],
      });

      await resolver.resolveRecordType('example.com', 'A');

      expect(
        udpTransport.mock.calls.map(([request]) => request.plainDns ?? false),
      ).toEqual(plainDnsPerCall);
    },
  );

  it('keeps asking in plain DNS for the rest of the request once a server has rejected EDNS', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, plainDns }) => {
        if (plainDns) throw new Error('timeout');

        return {
          ...buildReply(domain, recordType),
          rcode: 'FORMERR',
        } as DecodedPacket;
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    await expect(
      resolver.resolveRecordType('example.com', 'A'),
    ).rejects.toThrow();

    expect(
      udpTransport.mock.calls.map(([request]) => request.plainDns ?? false),
    ).toEqual([false, true, true]);
  });
});

describe('AuthoritativeResolver walk timeout', () => {
  it('gives up a walk at its timeout and keeps the types that resolved', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType }) =>
        recordType === 'TXT'
          ? new Promise<DecodedPacket>(() => {})
          : buildReply(domain, recordType, [buildAddress(domain)]),
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
      timeoutMs: 20,
    });

    const records = await resolver.resolveRecordTypes('example.com', [
      'A',
      'TXT',
    ]);

    expect(records.A.records).toEqual([
      expect.objectContaining({ data: '203.0.113.10' }),
    ]);

    expect(records.TXT).toMatchObject({
      records: [],
      error: { title: 'Authoritative DNS servers did not answer in time' },
    });
  });

  it('starts no new request once a walk has timed out', async () => {
    vi.useFakeTimers();

    try {
      // Every server refers one level deeper after 900ms, forever.
      let level = 0;

      const udpTransport = vi.fn<AuthoritativeUdpTransport>(
        async ({ domain, recordType }) => {
          level += 1;

          const zone = [
            ...Array.from({ length: level }, (_, i) => `l${level - i}`),
            'example.com',
          ].join('.');

          return new Promise<DecodedPacket>((resolve) =>
            setTimeout(
              () =>
                resolve(
                  buildReferral(
                    domain,
                    recordType,
                    zone,
                    [`ns.${zone}`],
                    [`1.1.1.${level}`],
                  ),
                ),
              900,
            ),
          );
        },
      );

      const resolver = new AuthoritativeResolver({
        udpTransport,
        rootServers: async () => ['192.0.2.1'],
        timeoutMs: 2000,
      });

      const result = resolver.resolveRecordType(
        'www.l9.l8.l7.l6.l5.l4.l3.l2.l1.example.com',
        'A',
      );

      const rejected = expect(result).rejects.toThrow('did not answer in time');
      await vi.advanceTimersByTimeAsync(2000);
      await rejected;

      const sentByTimeout = udpTransport.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5000);

      expect(udpTransport.mock.calls.length).toBe(sentByTimeout);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the delegations a late referral caches after a walk times out', async () => {
    vi.useFakeTimers();

    try {
      const udpTransport = vi.fn<AuthoritativeUdpTransport>(
        async ({ domain, recordType, nameserver }) => {
          if (nameserver === '192.0.2.1')
            return buildReferral(
              domain,
              recordType,
              'example.com',
              ['ns.example.com'],
              ['8.8.4.1'],
            );

          // Its referral to the deeper zone arrives after the walk timed out.
          if (nameserver === '8.8.4.1')
            return new Promise<DecodedPacket>((resolve) =>
              setTimeout(
                () =>
                  resolve(
                    buildReferral(
                      domain,
                      recordType,
                      'sub.example.com',
                      ['ns.sub.example.com'],
                      ['8.8.4.5'],
                    ),
                  ),
                1500,
              ),
            );

          return buildReply(domain, recordType, [buildAddress(domain)]);
        },
      );

      const resolver = new AuthoritativeResolver({
        udpTransport,
        rootServers: async () => ['192.0.2.1'],
        fallbackDeadlineMs: 500,
        timeoutMs: 1000,
      });

      const a = resolver.resolveRecordType('www.sub.example.com', 'A');
      const rejected = expect(a).rejects.toThrow('did not answer in time');
      await vi.advanceTimersByTimeAsync(5000);
      await rejected;

      udpTransport.mockClear();

      const mx = expect(
        resolver.resolveRecordType('www.sub.example.com', 'MX'),
      ).resolves.toBeDefined();

      await vi.advanceTimersByTimeAsync(5000);
      await mx;

      expect(
        udpTransport.mock.calls.map(([request]) => request.nameserver),
      ).toEqual(['8.8.4.5']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a glueless delegation it never asked after a walk times out', async () => {
    vi.useFakeTimers();

    try {
      const replyAfter = (packet: DecodedPacket, ms: number) =>
        new Promise<DecodedPacket>((resolve) =>
          setTimeout(() => resolve(packet), ms),
        );

      const udpTransport = vi.fn<AuthoritativeUdpTransport>(
        async ({ domain, recordType, nameserver }) => {
          if (nameserver !== '192.0.2.1')
            return buildReply(domain, recordType, [buildAddress(domain)]);

          // The NS addresses arrive after the walk timed out, the second
          // one later still.
          if (domain === 'ns1.example.net')
            return replyAfter(
              buildReply(domain, 'A', [buildAddress(domain, '8.8.4.1')]),
              1200,
            );

          if (domain === 'ns2.example.net')
            return replyAfter(
              buildReply(domain, 'A', [buildAddress(domain, '8.8.4.2')]),
              1500,
            );

          return buildReferral(domain, recordType, 'example.com', [
            'ns1.example.net',
            'ns2.example.net',
          ]);
        },
      );

      const resolver = new AuthoritativeResolver({
        udpTransport,
        rootServers: async () => ['192.0.2.1'],
        fallbackDeadlineMs: 500,
        timeoutMs: 1000,
      });

      const a = resolver.resolveRecordType('example.com', 'A');
      const rejected = expect(a).rejects.toThrow('did not answer in time');
      await vi.advanceTimersByTimeAsync(5000);
      await rejected;

      udpTransport.mockClear();

      const mx = expect(
        resolver.resolveRecordType('example.com', 'MX'),
      ).resolves.toBeDefined();

      await vi.advanceTimersByTimeAsync(5000);
      await mx;

      expect(udpTransport.mock.calls[0]?.[0].nameserver).toBe('8.8.4.1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('caches no non-authoritative NS address after a walk times out', async () => {
    vi.useFakeTimers();

    try {
      const udpTransport = vi.fn<AuthoritativeUdpTransport>(
        async ({ domain, recordType, nameserver }) => {
          if (nameserver === '192.0.2.1')
            return domain === 'ns.example.net'
              ? buildReferral(
                  domain,
                  recordType,
                  'example.net',
                  ['a.example.net', 'b.example.net'],
                  ['8.8.4.1', '8.8.4.2'],
                )
              : buildReferral(domain, recordType, 'example.com', [
                  'ns.example.net',
                ]);

          // A deferred, non-authoritative address for the NS name...
          if (nameserver === '8.8.4.1')
            return {
              ...buildReply(domain, recordType, [
                buildAddress(domain, '8.8.4.9'),
              ]),
              flag_aa: false,
            };

          // ...while the rest return a referral, and only after the timeout.
          return new Promise<DecodedPacket>((resolve) =>
            setTimeout(
              () =>
                resolve(
                  buildReferral(
                    domain,
                    recordType,
                    'ns.example.net',
                    ['ns1.ns.example.net'],
                    ['8.8.4.3'],
                  ),
                ),
              1200,
            ),
          );
        },
      );

      const resolver = new AuthoritativeResolver({
        udpTransport,
        rootServers: async () => ['192.0.2.1'],
        fallbackDeadlineMs: 500,
        timeoutMs: 1000,
      });

      const a = resolver.resolveRecordType('example.com', 'A');
      const rejected = expect(a).rejects.toThrow('did not answer in time');
      await vi.advanceTimersByTimeAsync(5000);
      await rejected;

      expect(resolver['delegationCache'].get('example.com')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a cached delegation in place after a walk times out', async () => {
    vi.useFakeTimers();

    try {
      const udpTransport = vi.fn<AuthoritativeUdpTransport>(
        async ({ domain, recordType, nameserver }) => {
          if (nameserver === '192.0.2.1')
            return buildReferral(
              domain,
              recordType,
              'example.com',
              ['ns1.example.com', 'ns2.example.com'],
              ['8.8.4.1', '8.8.4.2'],
            );

          // The first delegated server lets TXT time out after the walk has.
          if (recordType === 'TXT')
            return new Promise<DecodedPacket>((_, reject) =>
              setTimeout(() => reject(new Error('timeout')), 1500),
            );

          return buildReply(domain, recordType, [buildAddress(domain)]);
        },
      );

      const resolver = new AuthoritativeResolver({
        udpTransport,
        rootServers: async () => ['192.0.2.1'],
        // As in production, the fallback deadline passes before the timeout.
        fallbackDeadlineMs: 500,
        timeoutMs: 1000,
      });

      await resolver.resolveRecordType('example.com', 'A');

      const txt = resolver.resolveRecordType('example.com', 'TXT');
      const rejected = expect(txt).rejects.toThrow('did not answer in time');
      await vi.advanceTimersByTimeAsync(5000);
      await rejected;

      udpTransport.mockClear();
      await resolver.resolveRecordType('example.com', 'MX');

      expect(
        udpTransport.mock.calls.map(([request]) => request.nameserver),
      ).toEqual(['8.8.4.1']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AuthoritativeResolver referral probe', () => {
  const buildMx = (name: string): Answer => ({
    name,
    type: 'MX',
    ttl: 300,
    data: { preference: 10, exchange: 'mail.example.com' },
  });

  it('asks servers above the registrable domain one question for every type but DS', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'com',
            ['a.gtld.test'],
            ['8.8.4.4'],
          );

        if (nameserver === '8.8.4.4')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['ns.example.net'],
            ['9.9.9.9'],
          );

        if (recordType === 'A')
          return buildReply(domain, recordType, [buildAddress(domain)]);

        if (recordType === 'MX')
          return buildReply(domain, recordType, [buildMx(domain)]);

        return buildReply(domain, recordType);
      },
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    const records = await resolver.resolveRecordTypes('www.example.com', [
      'A',
      'MX',
      'TXT',
      'DS',
    ]);

    const listAskedTypes = (nameserver: string) =>
      udpTransport.mock.calls
        .filter(([request]) => request.nameserver === nameserver)
        .map(([request]) => request.recordType)
        .toSorted();

    // DS asks for itself: the parent zone holds it.
    expect(listAskedTypes('192.0.2.1')).toEqual(['A', 'DS']);
    expect(listAskedTypes('8.8.4.4')).toEqual(['A', 'DS']);
    expect(listAskedTypes('9.9.9.9')).toEqual(['A', 'DS', 'MX', 'TXT']);

    expect(records.MX.records).toEqual([
      expect.objectContaining({ data: '10 mail.example.com' }),
    ]);

    expect(records.MX.trace).toEqual([
      'A www.example.com @ 192.0.2.1 (udp) -> redirect to 8.8.4.4',
      'A www.example.com @ 8.8.4.4 (udp) -> redirect to 9.9.9.9',
      'MX www.example.com @ 9.9.9.9 (udp) -> answer: 10 mail.example.com',
    ]);
  });

  it('asks its own question where the probe is answered, not referred', async () => {
    // A registry server that hosts the name itself (parent and child on one
    // server set): its answer to A says nothing about MX.
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType }) =>
        buildReply(
          domain,
          recordType,
          recordType === 'A' ? [buildAddress(domain)] : [buildMx(domain)],
        ),
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    const result = await resolver.resolveRecordType('example.com', 'MX');

    expect(result.records).toEqual([
      expect.objectContaining({ data: '10 mail.example.com' }),
    ]);

    expect(
      udpTransport.mock.calls.map(([request]) => request.recordType),
    ).toEqual(['A', 'MX']);
  });

  it('shares an authoritative NXDOMAIN from above the registrable domain', async () => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(
      async ({ domain, recordType, nameserver }) =>
        nameserver === '192.0.2.1'
          ? buildReferral(
              domain,
              recordType,
              'com',
              ['a.gtld.test'],
              ['8.8.4.4'],
            )
          : ({
              ...buildNodata(domain, recordType, 'com', 'a.gtld.test'),
              rcode: 'NXDOMAIN',
            } as DecodedPacket),
    );

    const resolver = new AuthoritativeResolver({
      udpTransport,
      rootServers: async () => ['192.0.2.1'],
    });

    const [mxResult, txtResult] = await Promise.all([
      resolver.resolveAnswers('missing.com', 'MX'),
      resolver.resolveAnswers('missing.com', 'TXT'),
    ]);

    expect(mxResult).toMatchObject({ answers: [], rcode: 'NXDOMAIN' });
    expect(txtResult).toMatchObject({ answers: [], rcode: 'NXDOMAIN' });

    expect(
      udpTransport.mock.calls.filter(
        ([request]) => request.nameserver === '8.8.4.4',
      ),
    ).toHaveLength(1);
  });
});

describe('AuthoritativeResolver refusals', () => {
  const buildFailure = (rcode: string, name: string, type: RecordType) =>
    ({ ...buildReply(name, type), rcode, flag_aa: false }) as DecodedPacket;

  // Two roots delegate example.com to `hosts`, at 1.0.0.1, 1.0.0.2 and so on,
  // which refuse every query. `override` replaces replies.
  const lookUpRefused = async ({
    name = 'example.com',
    hosts = ['ns1.example.net', 'ns2.example.net'],
    glue = [],
    recordType = 'TXT',
    fallbackDeadlineMs,
    override,
  }: {
    name?: string;
    hosts?: string[];
    glue?: string[];
    recordType?: RecordType;
    fallbackDeadlineMs?: number;
    override?: (
      request: AuthoritativeRequest,
    ) => DecodedPacket | Promise<DecodedPacket> | undefined;
  }) => {
    const udpTransport = vi.fn<AuthoritativeUdpTransport>(async (request) => {
      const { domain, nameserver } = request;
      const reply = await override?.(request);
      if (reply) return reply;

      if (!nameserver.startsWith('192.0.2.'))
        return buildFailure('REFUSED', domain, request.recordType);

      if (hosts.includes(domain))
        return buildReply(domain, request.recordType, [
          buildAddress(domain, `1.0.0.${hosts.indexOf(domain) + 1}`),
        ]);

      return buildReferral(
        domain,
        request.recordType,
        'example.com',
        hosts,
        glue,
      );
    });

    const resolver = new AuthoritativeResolver({
      rootServers: async () => ['192.0.2.1', '192.0.2.2'],
      udpTransport,
      fallbackDeadlineMs,
    });

    const error = await resolver
      .resolveRecordType(name, recordType)
      .catch((reason: unknown) => reason);

    return {
      error,
      asked: udpTransport.mock.calls.map(([request]) => request.nameserver),
    };
  };

  it.each<[string, Parameters<typeof lookUpRefused>[0]]>([
    ['glue', { glue: ['1.0.0.1', '1.0.0.2'] }],
    ['NS lookups', {}],
    ['glue for one and an NS lookup for the other', { glue: ['1.0.0.1'] }],
    [
      'glue while a root server is down',
      {
        glue: ['1.0.0.1', '1.0.0.2'],
        override: ({ nameserver }) => {
          if (nameserver === '192.0.2.2') throw new Error('timeout');
          return undefined;
        },
      },
    ],
  ])(
    'is not retryable when both nameservers, known from %s, refuse',
    async (_, setup) => {
      const { error, asked } = await lookUpRefused(setup);

      expect(error).toMatchObject({
        payload: {
          title: 'Authoritative DNS servers refused the query',
          retryable: false,
        },
      });

      expect(asked).toEqual(expect.arrayContaining(['1.0.0.1', '1.0.0.2']));
    },
  );

  it.each<[string, Parameters<typeof lookUpRefused>[0]]>([
    [
      'the other nameserver answers SERVFAIL',
      {
        override: ({ domain, recordType, nameserver }) =>
          nameserver === '1.0.0.2'
            ? buildFailure('SERVFAIL', domain, recordType)
            : undefined,
      },
    ],
    [
      'the other nameserver answers an extended code whose lower bits read REFUSED',
      {
        override: ({ domain, recordType, nameserver }) =>
          nameserver === '1.0.0.2'
            ? {
                ...buildFailure('REFUSED', domain, recordType),
                additionals: [
                  {
                    type: 'OPT',
                    name: '.',
                    udpPayloadSize: 1232,
                    extendedRcode: 240,
                    ednsVersion: 0,
                    flags: 0,
                    flag_do: false,
                    options: [],
                  },
                ],
              }
            : undefined,
      },
    ],
    [
      'the other nameserver times out',
      {
        override: ({ nameserver }) => {
          if (nameserver === '1.0.0.2') throw new Error('timeout');
          return undefined;
        },
      },
    ],
    [
      'the other nameserver is lame',
      {
        override: ({ domain, recordType, nameserver }) =>
          nameserver === '1.0.0.2'
            ? buildFailure('NOERROR', domain, recordType)
            : undefined,
      },
    ],
    [
      "the other nameserver's address lookup fails",
      {
        override: ({ domain, recordType }) =>
          domain === 'ns2.example.net'
            ? buildFailure('SERVFAIL', domain, recordType)
            : undefined,
      },
    ],
    [
      'the other nameserver has no glue and its address lookup fails',
      {
        glue: ['1.0.0.1'],
        override: ({ domain, recordType }) =>
          domain === 'ns2.example.net'
            ? buildFailure('SERVFAIL', domain, recordType)
            : undefined,
      },
    ],
    [
      'the glue of the other nameserver may be stale because its address lookup fails',
      {
        glue: ['1.0.0.1', '1.0.0.2'],
        override: ({ domain, recordType }) =>
          domain === 'ns2.example.net'
            ? buildFailure('SERVFAIL', domain, recordType)
            : undefined,
      },
    ],
    [
      'a fifth nameserver is never looked up',
      { hosts: [1, 2, 3, 4, 5].map((i) => `ns${i}.example.net`) },
    ],
    [
      'the other nameserver is skipped at the deadline',
      {
        hosts: ['ns1.example.com', 'ns2.example.com'],
        glue: ['1.0.0.1', '1.0.0.2'],
        fallbackDeadlineMs: 0,
      },
    ],
    [
      'only a root server refuses and no nameserver address resolves',
      {
        override: ({ domain, recordType, nameserver }) => {
          if (domain !== 'example.com')
            return buildFailure('SERVFAIL', domain, recordType);

          return nameserver === '192.0.2.1'
            ? buildFailure('REFUSED', domain, recordType)
            : undefined;
        },
      },
    ],
    [
      'every root server refuses',
      {
        override: ({ domain, recordType }) =>
          buildFailure('REFUSED', domain, recordType),
      },
    ],
  ])('stays retryable when %s', async (_, setup) => {
    const { error } = await lookUpRefused(setup);

    expect(error).toMatchObject({
      payload: {
        title: 'Authoritative DNS servers did not answer',
        retryable: true,
      },
    });
  });

  it('judges a subdomain by the servers it is delegated to, not by its parent zone', async () => {
    const { error } = await lookUpRefused({
      name: 'www.example.com',
      glue: ['1.0.0.1', '1.0.0.2'],
      override: ({ domain, recordType, nameserver }) => {
        if (domain === 'ns3.example.net')
          return buildReply(domain, recordType, [
            buildAddress(domain, '1.0.0.3'),
          ]);

        return nameserver === '1.0.0.1' || nameserver === '1.0.0.2'
          ? buildReferral(
              domain,
              recordType,
              'www.example.com',
              ['ns3.example.net'],
              ['1.0.0.3'],
            )
          : undefined;
      },
    });

    expect(error).toMatchObject({ payload: { retryable: false } });
  });

  it("ignores a parent zone's nameservers listed in the same referral", async () => {
    const { error } = await lookUpRefused({
      override: ({ domain, recordType, nameserver }) => {
        if (!nameserver.startsWith('192.0.2.')) return undefined;

        const referral = buildReferral(
          domain,
          recordType,
          'example.com',
          ['ns1.example.com'],
          ['1.0.0.1'],
        );

        referral.authorities?.push({
          name: 'com',
          type: 'NS',
          ttl: 300,
          data: 'ns.registry.example',
        });

        return referral;
      },
    });

    expect(error).toMatchObject({ payload: { retryable: false } });
  });

  it('is not retryable when the servers of a cached delegation refuse and a new referral confirms them', async () => {
    const resolver = new AuthoritativeResolver({
      rootServers: async () => ['192.0.2.1'],
      udpTransport: async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['ns1.example.com'],
            ['1.0.0.1'],
          );

        return recordType === 'A'
          ? buildReply(domain, recordType, [buildAddress(domain)])
          : buildFailure('REFUSED', domain, recordType);
      },
    });

    await resolver.resolveRecordType('example.com', 'A');

    await expect(
      resolver.resolveRecordType('example.com', 'TXT'),
    ).rejects.toMatchObject({ payload: { retryable: false } });
  });

  it('stays retryable when a cached nameserver address fails and is gone from the next referral', async () => {
    let glue = ['1.0.0.1', '1.0.0.2'];

    const resolver = new AuthoritativeResolver({
      rootServers: async () => ['192.0.2.1'],
      udpTransport: async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            glue.map(() => 'ns1.example.com'),
            glue,
          );

        if (recordType === 'A')
          return buildReply(domain, recordType, [buildAddress(domain)]);

        return buildFailure(
          nameserver === '1.0.0.1' ? 'REFUSED' : 'SERVFAIL',
          domain,
          recordType,
        );
      },
    });

    await resolver.resolveRecordType('example.com', 'A');
    glue = ['1.0.0.1'];

    // The re-walk asks its own question, so it gets the new referral.
    await expect(
      resolver.resolveRecordType('example.com', 'TXT'),
    ).rejects.toMatchObject({ payload: { retryable: true } });
  });

  it('stays retryable when only a cached delegation, which may lack nameservers, refuses', async () => {
    let isRootDown = false;

    const resolver = new AuthoritativeResolver({
      rootServers: async () => ['192.0.2.1'],
      udpTransport: async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return isRootDown
            ? buildFailure('SERVFAIL', domain, recordType)
            : buildReferral(
                domain,
                recordType,
                'example.com',
                ['ns1.example.com', 'ns2.example.net'],
                ['1.0.0.1'],
              );

        return recordType === 'A'
          ? buildReply(domain, recordType, [buildAddress(domain)])
          : buildFailure('REFUSED', domain, recordType);
      },
    });

    await resolver.resolveRecordType('www.example.com', 'A');
    isRootDown = true;

    await expect(
      resolver.resolveRecordType('example.com', 'TXT'),
    ).rejects.toMatchObject({ payload: { retryable: true } });
  });

  // s3.amazonaws.com is a private suffix, so its names have another owner.
  it.each([
    { zone: 'example.com', host: 'ns1.example.com' },
    { zone: 'amazonaws.com', host: 'ns1.s3.amazonaws.com' },
  ])(
    'stays retryable when resolving $host reveals another nameserver that was never asked',
    async ({ zone, host }) => {
      const { error, asked } = await lookUpRefused({
        name: zone,
        override: ({ domain, recordType, nameserver }) => {
          if (nameserver === '1.0.0.2')
            return buildReply(domain, recordType, [
              buildAddress(domain, '1.0.0.1'),
            ]);

          if (nameserver === '1.0.0.1') return undefined;

          return domain === host
            ? buildReferral(
                domain,
                recordType,
                zone,
                [`ns2.${zone}`],
                ['1.0.0.2'],
              )
            : buildReferral(domain, recordType, zone, [host]);
        },
      });

      expect(asked).toContain('1.0.0.1');
      expect(error).toMatchObject({ payload: { retryable: true } });
    },
  );

  it('ignores the nameservers of a zone that does not contain the name', async () => {
    const { error } = await lookUpRefused({
      hosts: ['ns1.dns.example.com'],
      override: ({ domain, recordType, nameserver }) => {
        if (domain !== 'ns1.dns.example.com') return undefined;

        return nameserver === '1.0.0.3'
          ? buildReply(domain, recordType, [buildAddress(domain, '1.0.0.1')])
          : buildReferral(
              domain,
              recordType,
              'dns.example.com',
              ['ns3.example.net'],
              ['1.0.0.3'],
            );
      },
    });

    expect(error).toMatchObject({ payload: { retryable: false } });
  });

  it("is not retryable when only the lookups of the registry's nameservers fail", async () => {
    const { error } = await lookUpRefused({
      override: ({ domain, recordType, nameserver }) => {
        if (domain === 'ns1.registry.example')
          return buildFailure('SERVFAIL', domain, recordType);

        if (domain !== 'example.com') return undefined;

        if (nameserver === '1.0.0.4')
          return buildReferral(domain, recordType, 'example.com', [
            'ns1.example.net',
            'ns2.example.net',
          ]);

        return nameserver.startsWith('192.0.2.')
          ? buildReferral(
              domain,
              recordType,
              'com',
              ['ns1.registry.example'],
              ['1.0.0.4'],
            )
          : undefined;
      },
    });

    expect(error).toMatchObject({ payload: { retryable: false } });
  });

  // b.example's only nameserver is in a.example, which lists b.example's one:
  // looking up the first inside the lookup of the second is circular.
  it('is not retryable when a nameserver lookup fails only inside the lookup of another nameserver', async () => {
    const addresses: Record<string, string> = {
      'ns.a.example': '1.0.0.1',
      'ns.b.example': '1.0.0.2',
      'ns.c.example': '1.0.0.5',
    };

    const { error, asked } = await lookUpRefused({
      hosts: ['ns.a.example', 'ns.b.example'],
      override: ({ domain, recordType, nameserver }) => {
        if (!(domain in addresses)) return undefined;

        if (nameserver.startsWith('192.0.2.')) {
          if (domain === 'ns.a.example')
            return buildReferral(domain, recordType, 'a.example', [
              'ns.b.example',
              'ns.c.example',
            ]);

          if (domain === 'ns.b.example')
            return buildReferral(domain, recordType, 'b.example', [
              'ns.a.example',
            ]);
        }

        return buildReply(domain, recordType, [
          buildAddress(domain, addresses[domain]),
        ]);
      },
    });

    expect(asked).toEqual(expect.arrayContaining(['1.0.0.1', '1.0.0.2']));
    expect(error).toMatchObject({ payload: { retryable: false } });
  });

  it.each([
    {
      outcome: 'fails',
      reply: buildFailure('SERVFAIL', 'ns1.example.com', 'A'),
    },
    { outcome: 'never ends', reply: new Promise<DecodedPacket>(() => {}) },
  ])(
    'stays retryable when the only lookup of a nameserver, inside the lookup of another one, $outcome',
    async ({ reply }) => {
      const { error, asked } = await lookUpRefused({
        hosts: ['ns1.example.com', 'ns2.provider.example'],
        glue: ['1.0.0.1'],
        override: ({ domain, recordType, nameserver }) => {
          if (domain === 'ns1.example.com') return reply;

          if (domain === 'ns3.example.org')
            return buildReply(domain, recordType, [
              buildAddress(domain, '1.0.0.5'),
            ]);

          if (domain !== 'ns2.provider.example') return undefined;

          return nameserver === '1.0.0.5'
            ? buildReply(domain, recordType, [buildAddress(domain, '1.0.0.2')])
            : buildReferral(domain, recordType, 'provider.example', [
                'ns1.example.com',
                'ns3.example.org',
              ]);
        },
      });

      expect(asked).toEqual(expect.arrayContaining(['1.0.0.1', '1.0.0.2']));
      expect(error).toMatchObject({ payload: { retryable: true } });
    },
  );

  it('stays retryable when the lookup of a nameserver still runs inside a slower branch', async () => {
    const addresses: Record<string, string> = {
      'ns2.provider.example': '1.0.0.2',
      'ns3.example.org': '1.0.0.5',
    };

    const { error, asked } = await lookUpRefused({
      hosts: ['ns1.example.com', 'ns2.provider.example'],
      glue: ['1.0.0.1'],
      override: ({ domain, recordType, nameserver }) => {
        if (domain === 'ns1.example.com') return new Promise(() => {});

        if (domain === 'ns4.other.example')
          return buildReferral(domain, recordType, 'other.example', [
            'ns1.example.com',
          ]);

        if (domain === 'ns2.provider.example' && nameserver !== '1.0.0.5')
          return buildReferral(domain, recordType, 'provider.example', [
            'ns3.example.org',
            'ns4.other.example',
          ]);

        return domain in addresses
          ? buildReply(domain, recordType, [
              buildAddress(domain, addresses[domain]),
            ])
          : undefined;
      },
    });

    expect(asked).toEqual(expect.arrayContaining(['1.0.0.1', '1.0.0.2']));
    expect(error).toMatchObject({ payload: { retryable: true } });
  });

  it('stays retryable when a deeper zone listed in the same referral has a failing nameserver', async () => {
    const { error, asked } = await lookUpRefused({
      name: 'www.sub.example.com',
      override: ({ domain, recordType, nameserver }) => {
        if (nameserver === '1.0.0.2')
          return buildFailure('SERVFAIL', domain, recordType);

        if (!nameserver.startsWith('192.0.2.')) return undefined;

        const referral = buildReferral(
          domain,
          recordType,
          'example.com',
          ['ns1.example.com', 'ns1.sub.example.com'],
          ['1.0.0.1', '1.0.0.2'],
        );

        referral.authorities![1].name = 'sub.example.com';
        return referral;
      },
    });

    expect(asked).toEqual(expect.arrayContaining(['1.0.0.1', '1.0.0.2']));
    expect(error).toMatchObject({ payload: { retryable: true } });
  });

  it.each([
    ['another nameserver', 'ns2.sub.example.com'],
    ['another address of the nameserver', 'ns1.sub.example.com'],
  ])(
    'stays retryable when a rejected referral lists %s of the deeper zone',
    async (_, host) => {
      const { error, asked } = await lookUpRefused({
        name: 'www.sub.example.com',
        glue: ['1.0.0.1', '1.0.0.2'],
        override: ({ domain, recordType, nameserver }) => {
          // Repeats its own zone first, which the walk rejects as a loop.
          if (nameserver === '1.0.0.1') {
            const referral = buildReferral(
              domain,
              recordType,
              'example.com',
              ['ns1.example.net', host],
              ['1.0.0.1', '1.0.0.3'],
            );

            referral.authorities![1].name = 'sub.example.com';
            return referral;
          }

          return nameserver === '1.0.0.2'
            ? buildReferral(
                domain,
                recordType,
                'sub.example.com',
                ['ns1.sub.example.com'],
                ['1.0.0.4'],
              )
            : undefined;
        },
      });

      expect(asked).toContain('1.0.0.4');
      expect(asked).not.toContain('1.0.0.3');
      expect(error).toMatchObject({ payload: { retryable: true } });
    },
  );

  it('stays retryable when a nameserver is named like a cached address', async () => {
    const resolver = new AuthoritativeResolver({
      rootServers: async () => ['192.0.2.1'],
      udpTransport: async ({ domain, recordType, nameserver }) => {
        if (domain === '1.0.0.1') return buildReply(domain, recordType);

        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['ns1.example.com', 'ns2.example.com'],
            ['1.0.0.1', '1.0.0.2'],
          );

        if (domain === 'example.com')
          return buildReply(domain, recordType, [buildAddress(domain)]);

        return nameserver === '1.0.0.1'
          ? buildFailure('REFUSED', domain, recordType)
          : buildReferral(domain, recordType, 'sub.example.com', ['1.0.0.1']);
      },
    });

    await resolver.resolveRecordType('example.com', 'A');

    await expect(
      resolver.resolveRecordType('www.sub.example.com', 'TXT'),
    ).rejects.toMatchObject({ payload: { retryable: true } });
  });

  it('stays retryable when the nameservers also refuse the lookups of their own addresses', async () => {
    const { error } = await lookUpRefused({
      glue: ['1.0.0.1', '1.0.0.2'],
      override: ({ domain, recordType, nameserver }) =>
        domain !== 'example.com' && nameserver.startsWith('192.0.2.')
          ? buildReferral(
              domain,
              recordType,
              'example.net',
              ['ns1.example.net', 'ns2.example.net'],
              ['1.0.0.1', '1.0.0.2'],
            )
          : undefined,
    });

    expect(error).toMatchObject({ payload: { retryable: true } });
  });

  it('stays retryable when a registry on a private suffix refuses', async () => {
    const { error } = await lookUpRefused({
      name: 'example.uk.com',
      override: ({ domain, recordType, nameserver }) =>
        domain === 'example.uk.com' && nameserver.startsWith('192.0.2.')
          ? buildReferral(
              domain,
              recordType,
              'uk.com',
              ['ns1.example.net'],
              ['1.0.0.1'],
            )
          : undefined,
    });

    expect(error).toMatchObject({ payload: { retryable: true } });
  });

  it('stays retryable when the cached servers of a subdomain fail and its parent zone then refuses', async () => {
    const resolver = new AuthoritativeResolver({
      rootServers: async () => ['192.0.2.1'],
      udpTransport: async ({ domain, recordType, nameserver }) => {
        if (nameserver === '192.0.2.1')
          return buildReferral(
            domain,
            recordType,
            'example.com',
            ['ns1.example.com'],
            ['1.0.0.1'],
          );

        if (recordType !== 'A')
          return buildFailure(
            nameserver === '1.0.0.1' ? 'REFUSED' : 'SERVFAIL',
            domain,
            recordType,
          );

        return nameserver === '1.0.0.1'
          ? buildReferral(
              domain,
              recordType,
              'www.example.com',
              ['ns1.www.example.com'],
              ['1.0.0.3'],
            )
          : buildReply(domain, recordType, [buildAddress(domain)]);
      },
    });

    await resolver.resolveRecordType('www.example.com', 'A');

    await expect(
      resolver.resolveRecordType('www.example.com', 'TXT'),
    ).rejects.toMatchObject({ payload: { retryable: true } });
  });

  it('stays retryable when the registry refuses the DS lookup it answers itself', async () => {
    const { error } = await lookUpRefused({
      recordType: 'DS',
      override: ({ domain, recordType, nameserver }) => {
        if (domain === 'example.com' && nameserver.startsWith('192.0.2.'))
          return buildReferral(
            domain,
            recordType,
            'com',
            ['ns1.example.net'],
            ['1.0.0.1'],
          );

        return undefined;
      },
    });

    expect(error).toMatchObject({ payload: { retryable: true } });
  });
});
