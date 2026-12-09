import { describe, expect, it } from 'vitest';

import { verifyWithDnskey } from './algorithms';
import { generateSigner, signData } from './test-helpers';

describe('verifyWithDnskey', () => {
  const data = Buffer.from('canonical signed data');

  it('accepts an RSA, ECDSA or Ed25519 signature only over the data it signed', () => {
    for (const algorithm of [8, 13, 15] as const) {
      const signer = generateSigner(algorithm);
      const signature = signData(signer, data);
      const verify = (signed: Buffer) =>
        verifyWithDnskey(signer.dnskey, signed, signature);

      expect(verify(data), `algorithm ${algorithm}`).toBe(true);
      expect(verify(Buffer.from('other data')), `algorithm ${algorithm}`).toBe(
        false,
      );
    }
  });

  it('reads an unknown algorithm or a malformed key as unverified instead of throwing', () => {
    const signer = generateSigner(13);
    const signature = signData(signer, data);
    const verify = (algorithm: number, key: Buffer) =>
      verifyWithDnskey({ flags: 257, algorithm, key }, data, signature);

    expect(verify(99, signer.dnskey.key), 'unknown algorithm').toBe(false);
    expect(verify(13, Buffer.alloc(10)), 'short ECDSA key').toBe(false);
    expect(verify(8, Buffer.alloc(0)), 'empty RSA key').toBe(false);
  });

  it('rejects an ECDSA key that is not exactly two coordinates long (RFC 6605 §4)', () => {
    const signer = generateSigner(13);
    const signature = signData(signer, data);
    const x = signer.dnskey.key.subarray(0, 32);
    const y = signer.dnskey.key.subarray(32);
    const zero = Buffer.alloc(1);
    const verify = (...key: Buffer[]) =>
      verifyWithDnskey(
        { ...signer.dnskey, key: Buffer.concat(key) },
        data,
        signature,
      );

    expect(verify(x, y), '64 bytes').toBe(true);
    expect(verify(x, zero, y), '65 bytes').toBe(false);
    expect(verify(zero, x, zero, y), '66 bytes').toBe(false);
  });
});
