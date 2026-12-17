// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

function encodeReply(question: Question, id: number) {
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

      return dnsPacket.decode(encodeReply(question, 1));
    },
  });
}

const missingTools = ['dig', 'unbound-host'].filter((tool) => {
  const { error } = spawnSync(tool, ['-h']);
  return error && 'code' in error && error.code === 'ENOENT';
});

if (missingTools.length) {
  const message = `Missing DNS tools on PATH: ${missingTools.join(', ')}`;

  if (process.env.CI === 'true') throw new Error(message);

  process.emitWarning(`Skipping authoritative DNS comparisons. ${message}`);
}

describe.skipIf(missingTools.length > 0)(
  'authoritative DNS against dig and Unbound',
  () => {
    let port: number;
    let config: string;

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

      const directory = await mkdtemp(join(tmpdir(), 'dd-unbound-'));
      config = join(directory, 'unbound.conf');

      await writeFile(
        config,
        `server:
  do-not-query-localhost: no
  qname-minimisation: no
  module-config: "iterator"
stub-zone:
  name: "${zone}."
  stub-addr: 127.0.0.1@${port}
  stub-prime: no
`,
      );

      return async () => {
        server.close();
        await rm(directory, { recursive: true });
      };
    });

    async function query(name: string, type: 'A' | 'AAAA') {
      const [actual, dig, unbound] = await Promise.all([
        createResolver().resolveAnswers(name, type),
        execa('dig', [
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
        ]),
        execa(
          'unbound-host',
          ['-C', config, '-4', '-v', '-t', type, name + '.'],
          { reject: false, timeout: 3_000 },
        ),
      ]);

      const status = dig.stdout.match(/status: (\w+)/)?.[1];

      const addresses = dig.stdout
        .split('\n')
        .map((line) => line.trim().split(/\s+/))
        .filter((fields) => fields[3] === type)
        .map((fields) => fields[4])
        .sort();

      expect(unbound.exitCode, unbound.stderr).toBe(0);

      const resolved = Array.from(
        unbound.stdout.matchAll(/has (?:IPv6 )?address (\S+)/g),
        (match) => match[1],
      ).sort();

      return {
        actual,
        status,
        addresses,
        resolved,
        dig: dig.stdout,
        unbound: unbound.stdout,
      };
    }

    it.each(['A', 'AAAA'] as const)(
      'returns the same %s records as dig and Unbound in any order',
      async (type) => {
        const { actual, status, addresses, resolved } = await query(host, type);

        expect(status).toBe('NOERROR');
        expect(addresses).not.toHaveLength(0);
        expect(resolved).toEqual(addresses);

        expect(actual.rcode).toBe(status);
        expect(actual.answers.map((answer) => answer.data).sort()).toEqual(
          addresses,
        );
      },
    );

    it('leaves the target’s addresses off the alias even when Unbound follows the CNAME', async () => {
      const { actual, status, addresses, resolved, dig } = await query(
        alias,
        'A',
      );

      expect(dig).toMatch(/CNAME\s+www\.example\.org\./);
      expect(addresses).toHaveLength(2);
      expect(resolved).toEqual(addresses);

      expect(actual.rcode).toBe(status);
      expect(actual.answers).toEqual([]);
    });

    it('keeps an existing name with no AAAA records distinct from a missing name', async () => {
      const { actual, status, addresses, unbound } = await query(zone, 'AAAA');

      expect(status).toBe('NOERROR');
      expect(addresses).toEqual([]);
      expect(unbound).toContain('has no IPv6 address');

      expect(actual.rcode).toBe(status);
      expect(actual.answers).toEqual([]);
    });

    it('reports NXDOMAIN when the name itself is missing', async () => {
      const { actual, status, addresses, unbound } = await query(
        'missing.example.org',
        'A',
      );

      expect(status).toBe('NXDOMAIN');
      expect(addresses).toEqual([]);
      expect(unbound).toContain('3(NXDOMAIN)');

      expect(actual.rcode).toBe(status);
      expect(actual.answers).toEqual([]);
    });
  },
);
