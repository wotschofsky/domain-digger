import {
  sign as cryptoSign,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';

import type { DnskeyData, RrsigData } from 'dns-packet';

import { encodeDnskey, encodeName, getKeyTag } from './wire';

// The signing side for keys we hold the private half of. The RRSIG prefix and
// RR framing are encoded independently of wire.ts, so a bug there cannot pass
// on both sides. Names, DNSKEY RDATA and key tags are shared; test-vectors.ts
// proves those against real-world signers.

export type Signer = { privateKey: KeyObject; dnskey: DnskeyData };

const encodeUInt16 = (value: number): Buffer => {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16BE(value);

  return buffer;
};

const encodeUInt32 = (value: number): Buffer => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);

  return buffer;
};

const exportJwk = (key: KeyObject, fields: string[]): Buffer[] => {
  const jwk = key.export({ format: 'jwk' }) as Record<string, string>;

  return fields.map((field) => Buffer.from(jwk[field], 'base64url'));
};

// A KSK for RSASHA256 (8), ECDSAP256SHA256 (13) or ED25519 (15).
export const generateSigner = (algorithm: 8 | 13 | 15): Signer => {
  const toSigner = (privateKey: KeyObject, key: Buffer[]): Signer => ({
    privateKey,
    dnskey: { flags: 257, algorithm, key: Buffer.concat(key) },
  });

  if (algorithm === 8) {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const [e, n] = exportJwk(pair.publicKey, ['e', 'n']);

    return toSigner(pair.privateKey, [Buffer.from([e.length]), e, n]);
  }

  if (algorithm === 13) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });

    return toSigner(pair.privateKey, exportJwk(pair.publicKey, ['x', 'y']));
  }

  const pair = generateKeyPairSync('ed25519');

  return toSigner(pair.privateKey, exportJwk(pair.publicKey, ['x']));
};

export const signData = ({ privateKey, dnskey }: Signer, data: Buffer) =>
  cryptoSign(
    dnskey.algorithm === 15 ? null : 'sha256',
    data,
    // DNSSEC ECDSA signatures are raw r||s; other key types ignore the encoding.
    { key: privateKey, dsaEncoding: 'ieee-p1363' },
  );

// `keys` is every DNSKEY at the apex. `labels` defaults to the owner's count
// and `signersName` to the owner.
export const signDnskeyRrset = (
  name: string,
  keys: DnskeyData[],
  signer: Signer,
  options: {
    inception: number;
    expiration: number;
    labels?: number;
    signersName?: string;
  },
): RrsigData => {
  const rrsig = {
    typeCovered: 'DNSKEY',
    algorithm: signer.dnskey.algorithm,
    labels: options.labels ?? name.split('.').filter(Boolean).length,
    originalTTL: 3600,
    expiration: options.expiration,
    inception: options.inception,
    keyTag: getKeyTag(signer.dnskey),
    signersName: options.signersName ?? name,
  };

  const type = encodeUInt16(48);
  const ttl = encodeUInt32(rrsig.originalTTL);

  const prefix = [
    type,
    Buffer.from([rrsig.algorithm, rrsig.labels]),
    ttl,
    encodeUInt32(rrsig.expiration),
    encodeUInt32(rrsig.inception),
    encodeUInt16(rrsig.keyTag),
    encodeName(rrsig.signersName),
  ];

  const records = keys
    .map(encodeDnskey)
    .toSorted(Buffer.compare)
    .flatMap((rdata) => [
      encodeName(name),
      type,
      encodeUInt16(1),
      ttl,
      encodeUInt16(rdata.length),
      rdata,
    ]);

  return {
    ...rrsig,
    signature: signData(signer, Buffer.concat([...prefix, ...records])),
  };
};
