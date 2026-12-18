// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';

import dnsPacket, { type Answer, type Question } from 'dns-packet';
import { execa } from 'execa';
import { beforeAll, describe, expect, it } from 'vitest';

import { AuthoritativeResolver } from './authoritative';

const zone = 'example.org';
const host = 'www.example.org';
const alias = 'alias.example.org';
const records: Answer[] = [
  { name: alias, type: 'CNAME', ttl: 60, data: host },
  { name: host, type: 'A', ttl: 60, data: '192.0.2.2' },
  { name: host, type: 'A', ttl: 60, data: '192.0.2.1' },
  { name: host, type: 'AAAA', ttl: 60, data: '2001:db8::1' },
  {
    name: host,
    type: 'MX',
    ttl: 600,
    data: { preference: 10, exchange: 'mail.example.org' },
  },
  { name: host, type: 'TXT', ttl: 120, data: ['v=spf1', '-all'] },
  { name: zone, type: 'A', ttl: 60, data: '192.0.2.3' },
];

const soa: Answer = {
  name: zone,
  type: 'SOA',
  ttl: 60,
  data: {
    mname: 'ns.example.org',
    rname: 'admin.example.org',
    serial: 1,
    refresh: 3600,
    retry: 600,
    expire: 86400,
    minimum: 60,
  },
};

// Google Public DNS wire replies for example.org, captured 2026-12-18.
// Re-encoding would lose the compression pointers in the SOA.
const captures = new Map([
  [
    'SOA',
    'AACBgAABAAEAAAAAB2V4YW1wbGUDb3JnAAAGAAHADAAGAAEAAAFDADUHa2F0ZWx5bgJucwpjbG91ZGZsYXJlA2NvbQADZG5zwDSQXxMIAAAnEAAACWAACTqAAAAHCA==',
  ],
  ['MX', 'AACBgAABAAEAAAAAB2V4YW1wbGUDb3JnAAAPAAHADAAPAAEAAAEsAAMAAAA='],
]);

function encodeReply(question: Question, id: number) {
  const capture = question.name === zone && captures.get(question.type);

  if (capture) {
    const packet = Buffer.from(capture, 'base64');
    packet.writeUInt16BE(id);
    return packet;
  }

  const owned = records.filter(
    (record) => record.name === question.name.toLowerCase(),
  );

  const answers = owned.filter(
    (record) => record.type === question.type || record.type === 'CNAME',
  );

  if (question.name === alias && question.type === 'A') {
    answers.push(
      ...records.filter(
        (record) => record.name === host && record.type === 'A',
      ),
    );
  }

  return dnsPacket.encode({
    type: 'response',
    id,
    questions: [question],
    flags: dnsPacket.AUTHORITATIVE_ANSWER | (owned.length ? 0 : 3),
    answers,
    authorities: answers.length ? [] : [soa],
  });
}

function createResolver() {
  return new AuthoritativeResolver({
    rootServers: async () => ['192.0.2.10'],
    udpTransport: async ({ nameserver, domain, recordType }) => {
      const question = { name: domain, type: recordType };

      // Only DD starts at the parent. The glue address never leaves this transport.
      if (nameserver === '192.0.2.10') {
        return dnsPacket.decode(
          dnsPacket.encode({
            type: 'response',
            questions: [question],
            authorities: [
              { name: zone, type: 'NS', ttl: 60, data: 'ns.example.org' },
            ],
            additionals: [
              { name: 'ns.example.org', type: 'A', ttl: 60, data: '1.1.1.1' },
            ],
          }),
        );
      }

      if (nameserver !== '1.1.1.1')
        throw new Error(`Unexpected server: ${nameserver}`);

      return dnsPacket.decode(encodeReply(question, 1));
    },
  });
}

const { error } = spawnSync('dig', ['-h']);
const missingDig = error && 'code' in error && error.code === 'ENOENT';

if (missingDig) {
  if (process.env.CI === 'true') throw new Error('Missing dig on PATH');

  process.emitWarning(
    'Skipping authoritative DNS comparisons. Missing dig on PATH.',
  );
}

describe.skipIf(missingDig)('authoritative DNS against dig', () => {
  let port: number;

  beforeAll(async () => {
    const server = createSocket('udp4');

    server.on('message', (message, peer) => {
      const query = dnsPacket.decode(message);

      if (!query.questions?.length || query.id === undefined) return;

      server.send(
        encodeReply(query.questions[0], query.id),
        peer.port,
        peer.address,
      );
    });

    server.bind(0, '127.0.0.1');
    await once(server, 'listening');
    port = server.address().port;

    return () => {
      server.close();
    };
  });

  async function queryDig(name: string, type: string) {
    const { stdout } = await execa('dig', [
      '@127.0.0.1',
      '-p',
      String(port),
      name + '.',
      type,
      '+norecurse',
      '+time=1',
      '+tries=1',
      '+noall',
      '+comments',
      '+answer',
    ]);

    const lines = stdout
      .split('\n')
      .filter((line) => line && !line.startsWith(';'))
      .map((line) => line.trim().replace(/\s+/g, ' '))
      .sort();

    return { status: stdout.match(/status: (\w+)/)?.[1], lines };
  }

  it.each([
    [host, 'A', 60, ['192.0.2.1', '192.0.2.2'], ['192.0.2.1', '192.0.2.2']],
    [host, 'AAAA', 60, ['2001:db8::1'], ['2001:db8::1']],
    [alias, 'CNAME', 60, ['www.example.org.'], ['www.example.org']],
    [host, 'MX', 600, ['10 mail.example.org.'], ['10 mail.example.org']],
    [host, 'TXT', 120, ['"v=spf1" "-all"'], ['v=spf1 -all']],
    [zone, 'MX', 300, ['0 .'], ['0 .']],
    [
      zone,
      'SOA',
      323,
      [
        'katelyn.ns.cloudflare.com. dns.cloudflare.com. 2422149896 10000 2400 604800 1800',
      ],
      [
        'katelyn.ns.cloudflare.com dns.cloudflare.com 2422149896 10000 2400 604800 1800',
      ],
    ],
  ] as const)(
    'preserves the owner, type, TTL and data for %s %s',
    async (name, type, ttl, wire, display) => {
      const resolver = createResolver();
      const dig = await queryDig(name, type);
      const raw = await resolver.resolveAnswers(name, type);
      const { records } = await resolver.resolveRecordType(name, type);

      expect(dig.status).toBe('NOERROR');
      expect(dig.lines).toEqual(
        wire.map((data) => `${name}. ${ttl} IN ${type} ${data}`),
      );

      expect(raw.rcode).toBe(dig.status);
      expect(raw.answers).toMatchObject(
        display.map(() => ({ name, type, ttl })),
      );
      expect(records.toSorted((a, b) => a.data.localeCompare(b.data))).toEqual(
        display.map((data) => ({ name, type, TTL: ttl, data })),
      );
    },
  );

  it('leaves the target’s addresses off the alias', async () => {
    const dig = await queryDig(alias, 'A');
    const actual = await createResolver().resolveAnswers(alias, 'A');

    expect(dig.lines).toEqual([
      'alias.example.org. 60 IN CNAME www.example.org.',
      'www.example.org. 60 IN A 192.0.2.1',
      'www.example.org. 60 IN A 192.0.2.2',
    ]);

    expect(actual.rcode).toBe(dig.status);
    expect(actual.answers).toEqual([]);
  });

  it.each([
    [zone, 'AAAA', 'NOERROR'],
    ['missing.example.org', 'A', 'NXDOMAIN'],
  ] as const)(
    'reports %s %s as %s with no answers',
    async (name, type, status) => {
      const dig = await queryDig(name, type);
      const actual = await createResolver().resolveAnswers(name, type);

      expect(dig).toEqual({ status, lines: [] });
      expect(actual.rcode).toBe(dig.status);
      expect(actual.answers).toEqual([]);
    },
  );
});
