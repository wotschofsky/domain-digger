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

// Algorithm and key tag must agree before the digest counts: validators select
// keys by them (RFC 4035 §5.2), so a DS with the right digest and a wrong tag
// is no match. A DS may only point at a zone key (RFC 4034 §5.2).
const matchesKey = (ds: DsData, key: DnskeyData, zoneName: string): boolean =>
  isZoneKey(key) &&
  ds.algorithm === key.algorithm &&
  ds.keyTag === getKeyTag(key) &&
  (computeDsDigest(zoneName, key, ds.digestType)?.equals(ds.digest) ?? false);

export type DsLink = {
  // unsigned: no DS this validator can use, so the zone cannot be
  // authenticated (RFC 4035 §5.2). mismatch: the deciding DS records match no
  // key.
  status: 'unsigned' | 'mismatch' | 'linked';
  // The keys the deciding DS records vouch for, in DS order, each once.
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
  const deciding = new Set(
    usable.filter((ds) => !hasStrong || ds.digestType !== SHA1),
  );

  // An answer may repeat a DNSKEY. Matching distinct keys only keeps the copies
  // from multiplying the work and memory by the number of DS records.
  const distinctKeys = [
    ...new Map(
      keys.map((key) => [encodeDnskey(key).toString('hex'), key]),
    ).values(),
  ];

  const matches = dsRecords.map((ds) =>
    distinctKeys.filter((key) => matchesKey(ds, key, zoneName)),
  );

  // A Set: several DS records can match one key.
  const linkedKeys = new Set(
    matches.filter((_, index) => deciding.has(dsRecords[index])).flat(),
  );

  return {
    status:
      deciding.size === 0
        ? 'unsigned'
        : linkedKeys.size === 0
          ? 'mismatch'
          : 'linked',
    linkedKeys: [...linkedKeys],
    matched: matches.map((matching) => matching.length > 0),
  };
};
