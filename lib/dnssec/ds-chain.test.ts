import type { Answer } from 'dns-packet';
import { describe, expect, it, vi } from 'vitest';

import { UserFacingError } from '@/lib/user-facing-error';

import { computeDsDigest } from './ds';
import {
  DsChainNameNotFoundError,
  type DsChainQuery,
  resolveDsChain,
  resolveDsChainWithin,
} from './ds-chain';
import { generateSigner, signDnskeyRrset } from './test-helpers';
import { ROOT_DNSKEY_RRSIG, ROOT_DNSKEYS, ROOT_NOW } from './test-vectors';
import { getKeyTag } from './wire';

// Every walk is judged at ROOT_NOW, inside the captured root signature's
// validity window. Zones below the root sign with one generated key.
const NOW = ROOT_NOW;
const DAY = 86_400;
const WINDOW = { inception: NOW - DAY, expiration: NOW + DAY };
const KSK = generateSigner(13);

const buildSoa = (name: string): Answer => ({
  name,
  type: 'SOA',
  ttl: 60,
  data: {
    mname: `ns.${name}`,
    rname: `hostmaster.${name}`,
    serial: 1,
    refresh: 3600,
    retry: 600,
    expire: 86400,
    minimum: 60,
  },
});

// A delegation: the parent's NS RRset for a child zone cut.
const buildNs = (name: string): Answer => ({
  name,
  type: 'NS',
  ttl: 60,
  data: `ns.${name}`,
});

const buildHost = (name: string): Answer => ({
  name,
  type: 'A',
  ttl: 60,
  data: '192.0.2.1',
});

const buildKey = (name: string, key = KSK.dnskey): Answer => ({
  name,
  type: 'DNSKEY',
  ttl: 60,
  data: key,
});

// The RRSIG over a zone's DNSKEY RRset.
const buildKeySignature = (
  name: string,
  { keys = [KSK.dnskey], signer = KSK, window = WINDOW } = {},
): Answer => ({
  name,
  type: 'RRSIG',
  ttl: 60,
  data: signDnskeyRrset(name, keys, signer, window),
});

const buildDs = (name: string, { corrupt = false } = {}): Answer => {
  const digest = computeDsDigest(name, KSK.dnskey, 2)!;

  return {
    name,
    type: 'DS',
    ttl: 60,
    data: {
      keyTag: getKeyTag(KSK.dnskey),
      algorithm: KSK.dnskey.algorithm,
      digestType: 2,
      digest: corrupt ? Buffer.alloc(digest.length) : digest,
    },
  };
};

// The real root DNSKEY RRset, both IANA KSKs included, and its RRSIG.
const buildRoot = (): Answer[] => [
  ...ROOT_DNSKEYS.map((key) => buildKey('.', key)),
  { name: '.', type: 'RRSIG', ttl: 60, data: ROOT_DNSKEY_RRSIG },
];

// A delegated, signed zone apex whose parent publishes a matching DS.
const buildSignedZone = (name: string): Answer[] => [
  buildNs(name),
  buildSoa(name),
  buildKey(name),
  buildDs(name),
  buildKeySignature(name),
];

// Answers like AuthoritativeResolver.resolveAnswers over a small DNS tree:
// - a query returns the records its name owns
// - a name owning nothing but with descendants is an empty non-terminal (NODATA)
// - anything else is NXDOMAIN
// - the zone is the deepest NS owner at or above the name, above it for DS
const buildDnsTree =
  (records: Answer[]): DsChainQuery =>
  async (name, type) => {
    const labels = name === '.' ? [] : name.split('.');
    const zone = labels
      .map((_, index) => labels.slice(index).join('.'))
      .slice(type === 'DS' ? 1 : 0)
      .find((cut) =>
        records.some((record) => record.name === cut && record.type === 'NS'),
      );

    const exists =
      name === '.' ||
      records.some(
        (record) => record.name === name || record.name.endsWith(`.${name}`),
      );

    return {
      answers: records.filter(
        (record) => record.name === name && record.type === type,
      ),
      coveringRrsigs: records.flatMap((record) =>
        record.name === name &&
        record.type === 'RRSIG' &&
        record.data.typeCovered === type
          ? [record.data]
          : [],
      ),
      rcode: exists ? 'NOERROR' : 'NXDOMAIN',
      zone: zone ?? '.',
    };
  };

const walk = (name: string, records: (Answer | Answer[])[]) =>
  resolveDsChain(name, buildDnsTree(records.flat()), NOW);

describe('resolveDsChain', () => {
  it('follows matching DS records and valid key signatures down to the queried name', async () => {
    const chain = await walk('WWW.Example.COM.', [
      buildRoot(),
      buildSignedZone('com'),
      buildSignedZone('example.com'),
      buildSignedZone('www.example.com'),
    ]);

    expect(chain).toMatchObject({ name: 'www.example.com', verdict: 'intact' });
    expect(chain.breakAt).toBeUndefined();
    expect(
      chain.zones.map((zone) => [
        zone.name,
        zone.status,
        zone.keySignature?.outcome,
      ]),
    ).toEqual([
      ['.', 'intact', 'valid'],
      ['com', 'intact', 'valid'],
      ['example.com', 'intact', 'valid'],
      ['www.example.com', 'intact', 'valid'],
    ]);
  });

  it('keeps a host inside its signed zone instead of calling it unsigned', async () => {
    const chain = await walk('www.example.com', [
      buildRoot(),
      buildSignedZone('com'),
      buildSignedZone('example.com'),
      buildHost('www.example.com'),
    ]);

    expect(chain).toMatchObject({ name: 'www.example.com', verdict: 'intact' });
    expect(chain.zones.map((zone) => zone.name)).toEqual([
      '.',
      'com',
      'example.com',
    ]);
  });

  it('skips empty non-terminals between zone apexes', async () => {
    const chain = await walk('a.b.example.com', [
      buildRoot(),
      buildSignedZone('com'),
      buildSignedZone('example.com'),
      buildSignedZone('a.b.example.com'),
    ]);

    expect(chain.verdict).toBe('intact');
    expect(chain.zones.map((zone) => zone.name)).toEqual([
      '.',
      'com',
      'example.com',
      'a.b.example.com',
    ]);
  });

  it('does not take a DNSKEY owned by a host for a zone cut', async () => {
    const chain = await walk('www.example.com', [
      buildRoot(),
      buildSignedZone('com'),
      buildSignedZone('example.com'),
      buildKey('www.example.com'),
    ]);

    expect(chain.verdict).toBe('intact');
    expect(chain.zones.at(-1)?.name).toBe('example.com');
  });

  // No NS for example.com: the com servers host the child too, so the walk is
  // never referred and only the owned SOA marks the apex.
  it('finds an unsigned child by its own SOA when it shares the parent servers', async () => {
    const chain = await walk('www.example.com', [
      buildRoot(),
      buildSignedZone('com'),
      buildSoa('example.com'),
      buildHost('www.example.com'),
    ]);

    expect(chain).toMatchObject({
      verdict: 'unsigned',
      breakAt: 'example.com',
    });
    expect(chain.zones.map((zone) => zone.name)).toEqual([
      '.',
      'com',
      'example.com',
    ]);
  });

  // Like www.archives.gov: delegated without a DS, but the child servers
  // answer from the parent's zone, so only the referral marks the cut.
  it('finds an unsigned delegation whose servers host no zone at the cut', async () => {
    const chain = await walk('www.example.com', [
      buildRoot(),
      buildSignedZone('com'),
      buildSignedZone('example.com'),
      buildNs('www.example.com'),
      buildHost('www.example.com'),
    ]);

    expect(chain).toMatchObject({
      verdict: 'unsigned',
      breakAt: 'www.example.com',
    });
    expect(chain.zones.map((zone) => zone.name)).toEqual([
      '.',
      'com',
      'example.com',
      'www.example.com',
    ]);
  });

  it('keeps a wildcard query name and covers it by its zone', async () => {
    const chain = await walk('*.example.com', [
      buildRoot(),
      buildSignedZone('com'),
      buildSignedZone('example.com'),
    ]);

    expect(chain).toMatchObject({ name: '*.example.com', verdict: 'intact' });
    expect(chain.zones.at(-1)?.name).toBe('example.com');
  });

  it('carries an unsigned zone down to its descendants without checking their keys', async () => {
    const chain = await walk('example.com', [
      buildRoot(),
      buildSoa('com'),
      buildKey('com'),
      buildKeySignature('com'),
      buildSignedZone('example.com'),
    ]);

    expect(chain).toMatchObject({ verdict: 'unsigned', breakAt: 'com' });
    expect(
      chain.zones.map((zone) => [zone.status, zone.keySignature?.outcome]),
    ).toEqual([
      ['intact', 'valid'],
      ['unsigned', undefined],
      ['unsigned', undefined],
    ]);
  });

  it('breaks with a mismatch when no DNSKEY matches the published DS', async () => {
    const chain = await walk('com', [
      buildRoot(),
      buildSoa('com'),
      buildKey('com'),
      buildKeySignature('com'),
      buildDs('com', { corrupt: true }),
    ]);

    expect(chain).toMatchObject({ verdict: 'mismatch', breakAt: 'com' });
    expect(chain.zones[1].dsRecords[0].matched).toBe(false);
  });

  it('links both pinned IANA root KSKs and verifies the root key set', async () => {
    const chain = await walk('.', buildRoot());

    expect(chain.verdict).toBe('intact');
    expect(chain.zones[0].dsRecords.map((ds) => ds.matched)).toEqual([
      true,
      true,
    ]);
    expect(chain.zones[0].keySignature?.outcome).toBe('valid');
  });

  it('breaks on an expired key signature and carries the break down', async () => {
    const expired = { inception: NOW - 2 * DAY, expiration: NOW - DAY };
    const chain = await walk('www.example.com', [
      buildRoot(),
      buildSignedZone('com'),
      buildNs('example.com'),
      buildSoa('example.com'),
      buildKey('example.com'),
      buildDs('example.com'),
      buildKeySignature('example.com', { window: expired }),
      buildSignedZone('www.example.com'),
    ]);

    expect(chain).toMatchObject({
      verdict: 'bad-signature',
      breakAt: 'example.com',
    });
    expect(chain.zones[2].keySignature).toMatchObject({
      outcome: 'expired',
      rrsig: {
        inception: NOW - 2 * DAY,
        expiration: NOW - DAY,
      },
    });
    expect(chain.zones[3].status).toBe('bad-signature');
    expect(chain.zones[3].keySignature).toBeUndefined();
  });

  it('breaks when the key set carries no signature', async () => {
    const chain = await walk('com', [
      buildRoot(),
      buildSoa('com'),
      buildKey('com'),
      buildDs('com'),
    ]);

    expect(chain.verdict).toBe('bad-signature');
    expect(chain.zones[1].keySignature).toEqual({ outcome: 'missing' });
  });

  it('breaks when only a key no DS links signed the key set', async () => {
    const zsk = generateSigner(13);
    const keys = [KSK.dnskey, zsk.dnskey];
    const chain = await walk('com', [
      buildRoot(),
      buildSoa('com'),
      keys.map((key) => buildKey('com', key)),
      buildDs('com'),
      buildKeySignature('com', { keys, signer: zsk }),
    ]);

    expect(chain.verdict).toBe('bad-signature');
    expect(chain.zones[1].keySignature?.outcome).toBe('unauthenticated-signer');
  });

  it('judges each signature when it is checked, not when the walk started', async () => {
    // Only Date is faked, so the walk's own awaits still run.
    vi.useFakeTimers({ toFake: ['Date'] });

    try {
      vi.setSystemTime(NOW * 1000);
      const tree = buildDnsTree([buildRoot(), buildSignedZone('com')].flat());

      const chain = await resolveDsChain('com', async (name, type) => {
        // com's key signature expires while the walk is under way.
        if (name === 'com') vi.setSystemTime((WINDOW.expiration + 1) * 1000);

        return tree(name, type);
      });

      expect(chain.zones.map((zone) => zone.keySignature?.outcome)).toEqual([
        'valid',
        'expired',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails with a retryable error when the root serves no DNSKEYs', async () => {
    await expect(walk('example.com', [])).rejects.toMatchObject({
      payload: { retryable: true },
    });
  });

  it('reports NXDOMAIN at the queried name as not found', async () => {
    await expect(
      walk('missing.example.com', [
        buildRoot(),
        buildSignedZone('com'),
        buildSignedZone('example.com'),
      ]),
    ).rejects.toBeInstanceOf(DsChainNameNotFoundError);
  });

  it('rejects a name over 16 labels before querying', async () => {
    const query = vi.fn<DsChainQuery>();

    await expect(
      resolveDsChain(Array.from({ length: 17 }, () => 'a').join('.'), query),
    ).rejects.toBeInstanceOf(UserFacingError);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('resolveDsChainWithin', () => {
  it('names the queries still in flight when the deadline passes', async () => {
    vi.useFakeTimers();

    try {
      const settled = resolveDsChainWithin(
        'com',
        () => new Promise(() => {}),
        1000,
      ).catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(1000);
      const error = await settled;

      expect(error).toBeInstanceOf(UserFacingError);
      expect((error as Error).cause).toMatchObject({
        message: 'Still waiting after 1000ms for: . DNSKEY',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
