import type { DnskeyData, DsData } from 'dns-packet';
import { describe, expect, it, vi } from 'vitest';

import type * as Wire from './wire';
import { computeDsDigest, linkKeys } from './ds';
import { RFC_DS, RFC_KEY } from './test-vectors';
import { encodeDnskey, getKeyTag } from './wire';

// Counts DNSKEY encodings while keeping the real one.
vi.mock('./wire', async (importOriginal) => {
  const actual = await importOriginal<typeof Wire>();

  return { ...actual, encodeDnskey: vi.fn(actual.encodeDnskey) };
});

const ZONE = 'dskey.example.com';

// Digest types without a hash here (e.g. 3, GOST) get a SHA-256 stand-in.
const buildDs = (
  digestType: number,
  { key = RFC_KEY, corrupt = false } = {},
): DsData => {
  const digest =
    computeDsDigest(ZONE, key, digestType) ?? computeDsDigest(ZONE, key, 2)!;

  return {
    keyTag: getKeyTag(key),
    algorithm: key.algorithm,
    digestType,
    digest: corrupt ? Buffer.alloc(digest.length) : digest,
  };
};

describe('computeDsDigest', () => {
  it('computes the SHA-1 digest of the RFC 4034 example', () => {
    expect(
      computeDsDigest(ZONE, RFC_KEY, 1)?.toString('hex').toUpperCase(),
    ).toBe('2BB183AF5F22588179A53B0A98631FAD1A292118');
  });

  it('returns null for a digest type it cannot compute', () => {
    expect(computeDsDigest(ZONE, RFC_KEY, 99)).toBeNull();
  });
});

describe('linkKeys', () => {
  it('links a DS to the DNSKEY it hashes', () => {
    expect(linkKeys(ZONE, [RFC_DS], [RFC_KEY])).toEqual({
      status: 'linked',
      linkedKeys: [RFC_KEY],
      matched: [true],
    });
  });

  it('links a key once when several DS records match it or the answer repeats it', () => {
    const link = linkKeys(
      ZONE,
      [buildDs(2), buildDs(4)],
      [RFC_KEY, { ...RFC_KEY }],
    );

    expect(link.linkedKeys).toEqual([RFC_KEY]);
  });

  it('lists linked keys in one order, whatever order either answer arrives in', () => {
    const other = { ...RFC_KEY, flags: 257 };
    const dsRecords = [buildDs(2), buildDs(2, { key: other })];
    const keys = [RFC_KEY, other];

    expect(linkKeys(ZONE, dsRecords, keys).linkedKeys).toEqual([
      RFC_KEY,
      other,
    ]);
    expect(
      linkKeys(ZONE, dsRecords.toReversed(), keys.toReversed()).linkedKeys,
    ).toEqual([RFC_KEY, other]);
  });

  it('hashes a DNSKEY once per digest type, however many DS records point at it and copies the answer holds', () => {
    const dsRecords = Array.from({ length: 40 }, (_, index) =>
      buildDs(index % 2 === 0 ? 2 : 4),
    );
    const keys = Array.from({ length: 40 }, () => ({ ...RFC_KEY }));
    vi.mocked(encodeDnskey).mockClear();

    expect(linkKeys(ZONE, dsRecords, keys).linkedKeys).toEqual([RFC_KEY]);
    // 40 to tell the copies apart and one for each of the two digests.
    expect(encodeDnskey).toHaveBeenCalledTimes(42);
  });

  it('inspects no key when the zone has no DS records', () => {
    vi.mocked(encodeDnskey).mockClear();

    expect(linkKeys(ZONE, [], [RFC_KEY])).toEqual({
      status: 'unsigned',
      linkedKeys: [],
      matched: [],
    });
    expect(encodeDnskey).not.toHaveBeenCalled();
  });

  it('does not match a DS hashed over another owner name', () => {
    expect(linkKeys('other.example.com', [RFC_DS], [RFC_KEY])).toMatchObject({
      status: 'mismatch',
      matched: [false],
    });
  });

  it('does not match a DNSKEY without the Zone Key flag', () => {
    const key = { ...RFC_KEY, flags: RFC_KEY.flags & ~0x0100 };

    expect(linkKeys(ZONE, [buildDs(2, { key })], [key]).status).toBe(
      'mismatch',
    );
  });

  it('does not match a DS with the right digest and a wrong algorithm', () => {
    const ds = buildDs(2);

    expect(linkKeys(ZONE, [{ ...ds, algorithm: 8 }], [RFC_KEY]).status).toBe(
      'mismatch',
    );
  });

  it('does not match a DS with the right digest and a wrong key tag', () => {
    const ds = buildDs(1);

    expect(
      linkKeys(ZONE, [{ ...ds, keyTag: ds.keyTag + 1 }], [RFC_KEY]).status,
    ).toBe('mismatch');
  });

  it('matches an RSAMD5 DS by the Appendix B.1 key tag only', () => {
    const key = {
      flags: 256,
      algorithm: 1,
      key: Buffer.from([0x01, 0xaa, 0xbb, 0xcc]),
    };
    const ds = buildDs(1, { key });
    const link = (keyTag: number) => linkKeys(ZONE, [{ ...ds, keyTag }], [key]);

    expect(link(0xaabb).matched).toEqual([true]);
    // 0xc177: the general checksum, which RSAMD5 does not use.
    expect(link(0xc177).matched).toEqual([false]);
  });

  it('ignores SHA-1 next to a stronger digest, so it cannot hide a broken one', () => {
    const link = (...dsRecords: DsData[]) =>
      linkKeys(ZONE, dsRecords, [RFC_KEY]);
    const broken = (digestType: number) =>
      buildDs(digestType, { corrupt: true });

    expect(link(buildDs(2), broken(1))).toMatchObject({
      status: 'linked',
      matched: [true, false],
    });
    expect(link(buildDs(1), broken(2)).status).toBe('mismatch');
    expect(link(buildDs(1), broken(4)).status).toBe('mismatch');
    expect(link(broken(2), buildDs(4)).status).toBe('linked');
  });

  it('reads a DS set with only unsupported digests as unsigned', () => {
    expect(linkKeys(ZONE, [buildDs(3)], [RFC_KEY]).status).toBe('unsigned');
  });

  it('reads a DS for a signing algorithm it cannot verify as unsigned, even when it matches', () => {
    const dsa: DnskeyData = { flags: 257, algorithm: 3, key: Buffer.alloc(64) };

    expect(linkKeys(ZONE, [buildDs(2, { key: dsa })], [dsa])).toEqual({
      status: 'unsigned',
      linkedKeys: [],
      matched: [true],
    });
  });
});
