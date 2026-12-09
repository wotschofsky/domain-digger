import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

import type { DnskeyData } from 'dns-packet';

type Verifier =
  | { kty: 'RSA'; hash: string }
  | { kty: 'EC'; hash: string; crv: string; keyBytes: number }
  // EdDSA hashes internally.
  | { kty: 'OKP'; hash: null; crv: string };

// No verifier: a DS pointing at the algorithm makes the zone insecure, not
// bogus (RFC 4035 §5.2). RSAMD5 has none because validators must not validate
// it (RFC 8624 §3.1).
const SIGNING: Record<number, { name: string; verifier?: Verifier }> = {
  1: { name: 'RSAMD5' },
  3: { name: 'DSA' },
  5: { name: 'RSASHA1', verifier: { kty: 'RSA', hash: 'sha1' } },
  6: { name: 'DSA-NSEC3-SHA1' },
  7: { name: 'RSASHA1-NSEC3-SHA1', verifier: { kty: 'RSA', hash: 'sha1' } },
  8: { name: 'RSASHA256', verifier: { kty: 'RSA', hash: 'sha256' } },
  10: { name: 'RSASHA512', verifier: { kty: 'RSA', hash: 'sha512' } },
  12: { name: 'ECC-GOST' },
  13: {
    name: 'ECDSAP256SHA256',
    verifier: { kty: 'EC', hash: 'sha256', crv: 'P-256', keyBytes: 64 },
  },
  14: {
    name: 'ECDSAP384SHA384',
    verifier: { kty: 'EC', hash: 'sha384', crv: 'P-384', keyBytes: 96 },
  },
  15: { name: 'ED25519', verifier: { kty: 'OKP', hash: null, crv: 'Ed25519' } },
  16: { name: 'ED448', verifier: { kty: 'OKP', hash: null, crv: 'Ed448' } },
};

// No hash: a digest type that cannot be computed here. Weak: SHA-1 and GOST are
// no longer considered safe.
const DIGESTS: Record<number, { name: string; hash?: string; weak?: true }> = {
  1: { name: 'SHA-1', hash: 'sha1', weak: true },
  2: { name: 'SHA-256', hash: 'sha256' },
  3: { name: 'GOST R 34.11-94', weak: true },
  4: { name: 'SHA-384', hash: 'sha384' },
};

export const getAlgorithmName = (algorithm: number): string =>
  SIGNING[algorithm]?.name ?? `Algorithm ${algorithm}`;

export const canVerifyAlgorithm = (algorithm: number): boolean =>
  Boolean(SIGNING[algorithm]?.verifier);

export const getDigestName = (digestType: number): string =>
  DIGESTS[digestType]?.name ?? `Digest ${digestType}`;

export const getDigestHash = (digestType: number): string | undefined =>
  DIGESTS[digestType]?.hash;

export const isWeakDigest = (digestType: number): boolean =>
  Boolean(DIGESTS[digestType]?.weak);

const toJwk = (verifier: Verifier, key: Buffer): JsonWebKey => {
  switch (verifier.kty) {
    case 'RSA': {
      // RFC 3110: the exponent length takes one byte, or a zero and two more.
      const start = key[0] === 0 ? 3 : 1;
      const end = start + (key[0] === 0 ? key.readUInt16BE(1) : key[0]);

      return {
        kty: 'RSA',
        e: key.subarray(start, end).toString('base64url'),
        n: key.subarray(end).toString('base64url'),
      };
    }
    case 'EC': {
      // The key is the point x | y (RFC 6605 §4). Node reads a coordinate as
      // an integer of any length, so a padded key would pass.
      if (key.length !== verifier.keyBytes) throw new Error('Bad key length');

      const half = key.length / 2;

      return {
        kty: 'EC',
        crv: verifier.crv,
        x: key.subarray(0, half).toString('base64url'),
        y: key.subarray(half).toString('base64url'),
      };
    }
    case 'OKP':
      return { kty: 'OKP', crv: verifier.crv, x: key.toString('base64url') };
  }
};

// False, never a throw, for an algorithm without a verifier and for a key
// malformed for its algorithm: such a key can verify nothing.
export const verifyWithDnskey = (
  dnskey: DnskeyData,
  data: Buffer,
  signature: Buffer,
): boolean => {
  const verifier = SIGNING[dnskey.algorithm]?.verifier;
  if (!verifier) return false;

  try {
    const key = createPublicKey({
      key: toJwk(verifier, dnskey.key),
      format: 'jwk',
    });

    // DNSSEC ECDSA signatures are raw r||s (IEEE P1363), not DER. Other key
    // types ignore the encoding.
    return cryptoVerify(
      verifier.hash,
      data,
      { key, dsaEncoding: 'ieee-p1363' },
      signature,
    );
  } catch {
    return false;
  }
};
