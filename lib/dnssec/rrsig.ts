import type { DnskeyData, RrsigData } from 'dns-packet';

import { canonicalDnsName, type RecordType } from '@/lib/resolvers/base';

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
  canonicalDnsName(name).split('.').filter(Boolean).length;

// The conditions that fail an RRSIG without running its signing algorithm.
const findMetadataFailure = (
  rrsig: RrsigData,
  { ownerName, signerName, now }: RrsetSignatureParams,
): RrsigFailure | undefined => {
  if (canonicalDnsName(rrsig.signersName) !== canonicalDnsName(signerName)) {
    return 'invalid';
  }

  // An exact label count rejects wildcard expansions. Handle those (RFC 4035
  // §5.3.4) once leaf RRsets, which can be expansions, get checked.
  if (rrsig.labels !== countLabels(ownerName)) return 'invalid';
  if (now < rrsig.inception) return 'not-yet-valid';
  if (now > rrsig.expiration) return 'expired';
};

// The longest-lived signature that verifies wins. With none, the outcome names
// the failure that best explains why: expired before not-yet-valid before
// invalid.
export const checkRrsetSignatures = (
  params: RrsetSignatureParams,
): RrsetSignatureCheck => {
  const { type, rdatas, rrsigs, ownerName, trustedKeys } = params;

  // Longest-lived first, so the budget goes to the signatures that would win.
  const covering = rrsigs
    .filter((rrsig) => rrsig.typeCovered === type)
    .toSorted((a, b) => b.expiration - a.expiration);
  if (covering.length === 0) return { outcome: 'missing' };

  const signers = trustedKeys.filter(canSign);
  const failed: Partial<Record<RrsigFailure, RrsigData>> = {};
  let verifications = 0;

  for (const rrsig of covering) {
    // A key tag is a checksum, not an identifier: keys can share one, so every
    // key that matches gets its try.
    const candidates = signers.filter(
      (key) =>
        key.algorithm === rrsig.algorithm && getKeyTag(key) === rrsig.keyTag,
    );
    if (candidates.length === 0) continue;

    const failure = findMetadataFailure(rrsig, params);
    if (failure) {
      failed[failure] ??= rrsig;
      continue;
    }

    const signedData = encodeSignedData(rrsig, ownerName, rdatas);

    for (const key of candidates) {
      if (verifications === MAX_VERIFICATIONS) break;
      verifications++;

      if (verifyWithDnskey(key, signedData, rrsig.signature)) {
        return { outcome: 'valid', rrsig };
      }
    }

    failed.invalid ??= rrsig;
  }

  for (const outcome of ['expired', 'not-yet-valid', 'invalid'] as const) {
    const rrsig = failed[outcome];
    if (rrsig) return { outcome, rrsig };
  }

  return { outcome: 'unauthenticated-signer', rrsig: covering[0] };
};
