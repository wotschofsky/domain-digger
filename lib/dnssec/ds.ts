import { createHash } from 'node:crypto';

import type { DnskeyData, DsData } from 'dns-packet';

import { canVerifyAlgorithm, getDigestHash } from './algorithms';
import { encodeDnskey, encodeName, getKeyTag, isZoneKey } from './wire';

const SHA1 = 1;

// RFC 4034 §5.1.4: hash(owner name | DNSKEY RDATA). Null for a digest type
// that cannot be computed here.
export const computeDsDigest = (
  zoneName: string,
  key: DnskeyData,
  digestType: number,
): Buffer | null => {
  const hash = getDigestHash(digestType);
  if (!hash) return null;

  return createHash(hash)
    .update(encodeName(zoneName))
    .update(encodeDnskey(key))
    .digest();
};

// A zone key with what a DS record is compared against. Digests are kept per
// digest type, so each is computed once however many DS records name its tag.
type Candidate = {
  key: DnskeyData;
  tag: number;
  digests: Map<number, Buffer | null>;
};

// Algorithm and key tag must agree before the digest counts: validators select
// keys by them (RFC 4035 §5.2), so a DS with the right digest and a wrong tag
// is no match.
const matchesKey = (
  zoneName: string,
  ds: DsData,
  { key, tag, digests }: Candidate,
): boolean => {
  if (ds.algorithm !== key.algorithm || ds.keyTag !== tag) return false;

  if (!digests.has(ds.digestType)) {
    digests.set(ds.digestType, computeDsDigest(zoneName, key, ds.digestType));
  }

  return digests.get(ds.digestType)?.equals(ds.digest) ?? false;
};

export type DsLink = {
  // unsigned: no DS this validator can use, so the zone cannot be
  // authenticated (RFC 4035 §5.2). mismatch: the deciding DS records match no
  // key.
  status: 'unsigned' | 'mismatch' | 'linked';
  // The keys the deciding DS records vouch for, in RDATA order, each once.
  linkedKeys: DnskeyData[];
  // Per DS record, in input order: whether it matches a key, deciding or not.
  matched: boolean[];
};

// Only DS records with a supported digest and signing algorithm decide, and
// SHA-1 is ignored next to a stronger digest (RFC 4509 §3), so a matching
// SHA-1 record cannot hide a broken stronger one.
export const linkKeys = (
  zoneName: string,
  dsRecords: DsData[],
  keys: DnskeyData[],
): DsLink => {
  // Without DS records the zone is unsigned whatever keys it serves.
  if (dsRecords.length === 0) {
    return { status: 'unsigned', linkedKeys: [], matched: [] };
  }

  const usable = dsRecords.filter(
    (ds) => getDigestHash(ds.digestType) && canVerifyAlgorithm(ds.algorithm),
  );

  const hasStrong = usable.some((ds) => ds.digestType !== SHA1);
  const deciding = usable.filter((ds) => !hasStrong || ds.digestType !== SHA1);

  // A DS may only point at a zone key (RFC 4034 §5.2). Each distinct key once
  // and in RDATA order, so the linked keys depend on neither the order of the
  // answer nor its repeats.
  const candidates = keys
    .filter(isZoneKey)
    .map((key) => ({ key, rdata: encodeDnskey(key) }))
    .toSorted((a, b) => Buffer.compare(a.rdata, b.rdata))
    .filter(
      ({ rdata }, index, sorted) => !sorted[index - 1]?.rdata.equals(rdata),
    )
    .map(({ key }) => ({ key, tag: getKeyTag(key), digests: new Map() }));

  const linkedKeys = candidates
    .filter((candidate) =>
      deciding.some((ds) => matchesKey(zoneName, ds, candidate)),
    )
    .map(({ key }) => key);

  return {
    status:
      deciding.length === 0
        ? 'unsigned'
        : linkedKeys.length === 0
          ? 'mismatch'
          : 'linked',
    linkedKeys,
    matched: dsRecords.map((ds) =>
      candidates.some((candidate) => matchesKey(zoneName, ds, candidate)),
    ),
  };
};
