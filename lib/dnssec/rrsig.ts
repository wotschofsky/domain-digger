import type { DnskeyData, RrsigData } from 'dns-packet';

import { type RecordType, toCanonicalDnsName } from '@/lib/resolvers/base';

import { verifyWithDnskey } from './algorithms';
import { canSign, encodeSignedData, getKeyTag } from './wire';

type RrsigFailure = 'expired' | 'not-yet-valid' | 'invalid';

export type RrsetSignatureCheck =
  // No RRSIG covers the type.
  | { outcome: 'missing' }
  | {
      // unauthenticated-signer: RRSIGs exist, but none names a trusted key.
      outcome: 'valid' | 'unauthenticated-signer' | RrsigFailure;
      // Explains the outcome. Unless valid, its fields are unverified claims.
      rrsig: RrsigData;
    };

type RrsetSignatureParams = {
  type: RecordType;
  // Canonical RDATA of each record in the RRset (RFC 4034 §6.2).
  rdatas: Buffer[];
  // RRSIGs served with the answer; only those covering `type` count.
  rrsigs: RrsigData[];
  ownerName: string;
  signerName: string;
  // Signatures by any other key carry no weight.
  trustedKeys: DnskeyData[];
  // Unix seconds the validity window is judged against.
  now: number;
};

// KeyTrap (CVE-2023-50387): colliding key tags and stacked RRSIGs demand one
// check per (RRSIG, key) pair. Checks past the budget count as failed. Honest
// zones need one per RRSIG and signing key, a few during a rollover.
const MAX_VERIFICATIONS = 8;

const countLabels = (name: string): number =>
  toCanonicalDnsName(name).split('.').filter(Boolean).length;

// The conditions that fail an RRSIG without running its signing algorithm.
const findMetadataFailure = (
  rrsig: RrsigData,
  { ownerName, signerName, now }: RrsetSignatureParams,
): RrsigFailure | undefined => {
  if (
    toCanonicalDnsName(rrsig.signersName) !== toCanonicalDnsName(signerName)
  ) {
    return 'invalid';
  }

  // An exact label count rejects wildcard expansions. Handle those (RFC 4035
  // §5.3.4) once leaf RRsets, which can be expansions, get checked.
  if (rrsig.labels !== countLabels(ownerName)) return 'invalid';
  if (now < rrsig.inception) return 'not-yet-valid';
  if (now > rrsig.expiration) return 'expired';
};

// Longest-lived first, so the budget goes to the signatures that would win.
// Ties fall to the fields below before the answer's order, which then no
// longer changes the outcome.
const compareRrsigs = (a: RrsigData, b: RrsigData): number =>
  b.expiration - a.expiration ||
  a.keyTag - b.keyTag ||
  a.algorithm - b.algorithm ||
  a.signersName.localeCompare(b.signersName) ||
  b.inception - a.inception ||
  a.originalTTL - b.originalTTL ||
  Buffer.compare(a.signature, b.signature);

// The longest-lived signature that verifies within the budget wins. With none,
// the outcome names the failure that best explains why: expired before
// not-yet-valid before invalid.
export const checkRrsetSignatures = (
  params: RrsetSignatureParams,
): RrsetSignatureCheck => {
  const { type, rdatas, rrsigs, ownerName, trustedKeys } = params;

  const covering = rrsigs
    .filter((rrsig) => rrsig.typeCovered === type)
    .toSorted(compareRrsigs);
  if (covering.length === 0) return { outcome: 'missing' };

  // Tagged once: an answer can pair hundreds of RRSIGs with hundreds of keys.
  const signers = trustedKeys
    .filter(canSign)
    .map((key) => ({ key, tag: getKeyTag(key) }));
  const failed: Partial<Record<RrsigFailure, RrsigData>> = {};
  let budget = MAX_VERIFICATIONS;

  for (const rrsig of covering) {
    // A key tag is a checksum, not an identifier: keys can share one, so each
    // key that matches is tried while the budget lasts.
    const candidates = signers.filter(
      ({ key, tag }) =>
        key.algorithm === rrsig.algorithm && tag === rrsig.keyTag,
    );
    if (candidates.length === 0) continue;

    const failure = findMetadataFailure(rrsig, params);
    if (failure) {
      failed[failure] ??= rrsig;
      continue;
    }

    const affordable = candidates.slice(0, budget);
    budget -= affordable.length;

    // Past the budget the RRset is not encoded either.
    if (affordable.length > 0) {
      const signedData = encodeSignedData(rrsig, ownerName, rdatas);
      const isValid = affordable.some(({ key }) =>
        verifyWithDnskey(key, signedData, rrsig.signature),
      );
      if (isValid) return { outcome: 'valid', rrsig };
    }

    failed.invalid ??= rrsig;
  }

  for (const outcome of ['expired', 'not-yet-valid', 'invalid'] as const) {
    const rrsig = failed[outcome];
    if (rrsig) return { outcome, rrsig };
  }

  return { outcome: 'unauthenticated-signer', rrsig: covering[0] };
};
