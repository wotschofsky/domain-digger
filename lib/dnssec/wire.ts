import type { DnskeyData, RrsigData } from 'dns-packet';
import { toType } from 'dns-packet/types';

import { toCanonicalDnsName } from '@/lib/resolvers/base';

// Canonical wire forms (RFC 4034 §6): the bytes DS digests and RRSIGs cover.

export const encodeName = (name: string): Buffer => {
  const labels = toCanonicalDnsName(name).split('.').filter(Boolean);

  return Buffer.concat([
    ...labels.flatMap((label) => [
      Buffer.from([label.length]),
      Buffer.from(label, 'ascii'),
    ]),
    Buffer.from([0]),
  ]);
};

// RDATA: flags | protocol (always 3) | algorithm | public key.
export const encodeDnskey = (key: DnskeyData): Buffer => {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(key.flags, 0);
  head.writeUInt8(3, 2);
  head.writeUInt8(key.algorithm, 3);

  return Buffer.concat([head, key.key]);
};

// DNSKEY flag bits (RFC 4034 §2.1.1, RFC 5011 §7).
const ZONE = 0x0100;
const REVOKE = 0x0080;
const SEP = 0x0001;

export const isZoneKey = (key: DnskeyData): boolean => (key.flags & ZONE) !== 0;

// Secure Entry Point: by convention the KSK a DS points at.
export const isSepKey = (key: DnskeyData): boolean => (key.flags & SEP) !== 0;

// A key that revoked itself must not be trusted to sign (RFC 5011 §2.1).
export const canSign = (key: DnskeyData): boolean =>
  (key.flags & (ZONE | REVOKE)) === ZONE;

// RFC 4034 Appendix B. RSAMD5 (B.1) reads the tag off the key's tail instead.
export const getKeyTag = (key: DnskeyData): number => {
  const rdata = encodeDnskey(key);
  if (key.algorithm === 1) return rdata.readUInt16BE(rdata.length - 3);

  let sum = 0;
  for (const [index, byte] of rdata.entries()) {
    sum += index & 1 ? byte : byte << 8;
  }

  return (sum + (sum >> 16)) & 0xffff;
};

// owner | type | class IN | original TTL | RDATA length | RDATA.
const encodeRecord = (
  owner: Buffer,
  type: number,
  ttl: number,
  rdata: Buffer,
): Buffer => {
  const head = Buffer.alloc(10);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(1, 2);
  head.writeUInt32BE(ttl, 4);
  head.writeUInt16BE(rdata.length, 8);

  return Buffer.concat([owner, head, rdata]);
};

// What an RRSIG signs (RFC 4034 §3.1.8.1): its RDATA up to the signature, then
// the RRset in canonical order. A record served twice counts once (§6.3), or a
// valid signature reads as bogus.
export const encodeSignedData = (
  rrsig: RrsigData,
  ownerName: string,
  rdatas: Buffer[],
): Buffer => {
  const type = toType(rrsig.typeCovered);
  const owner = encodeName(ownerName);

  const head = Buffer.alloc(18);
  head.writeUInt16BE(type, 0);
  head.writeUInt8(rrsig.algorithm, 2);
  head.writeUInt8(rrsig.labels, 3);
  head.writeUInt32BE(rrsig.originalTTL, 4);
  head.writeUInt32BE(rrsig.expiration, 8);
  head.writeUInt32BE(rrsig.inception, 12);
  head.writeUInt16BE(rrsig.keyTag, 16);

  const records = rdatas
    .toSorted(Buffer.compare)
    .filter((rdata, index, sorted) => !sorted[index - 1]?.equals(rdata))
    .map((rdata) => encodeRecord(owner, type, rrsig.originalTTL, rdata));

  return Buffer.concat([head, encodeName(rrsig.signersName), ...records]);
};
