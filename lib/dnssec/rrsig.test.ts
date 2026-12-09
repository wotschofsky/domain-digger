import type { DnskeyData, RrsigData } from 'dns-packet';
import { describe, expect, it, vi } from 'vitest';

import type * as Algorithms from './algorithms';
import type * as Wire from './wire';
import { verifyWithDnskey } from './algorithms';
import { checkRrsetSignatures } from './rrsig';
import { generateSigner, signDnskeyRrset } from './test-helpers';
import {
  ROOT_DNSKEY_RRSIG,
  ROOT_DNSKEYS,
  ROOT_NOW,
  WSKY_DNSKEY_RRSIG,
  WSKY_DNSKEYS,
  WSKY_NOW,
} from './test-vectors';
import { encodeDnskey, encodeSignedData, getKeyTag } from './wire';

// Counts signature verifications, RRset encodings and key tag computations
// while keeping the real implementations.
vi.mock('./algorithms', async (importOriginal) => {
  const actual = await importOriginal<typeof Algorithms>();

  return { ...actual, verifyWithDnskey: vi.fn(actual.verifyWithDnskey) };
});

vi.mock('./wire', async (importOriginal) => {
  const actual = await importOriginal<typeof Wire>();

  return {
    ...actual,
    encodeSignedData: vi.fn(actual.encodeSignedData),
    getKeyTag: vi.fn(actual.getKeyTag),
  };
});

// Generated signatures are valid from 1000 to 2000 and judged at 1500.
const WINDOW = { inception: 1000, expiration: 2000 };

// Other key material with the same key tag: moving `n` between two odd-offset
// bytes leaves the RFC 4034 checksum unchanged.
const buildSameTagKey = (key: Buffer, n: number): Buffer => {
  const odd = [...key.keys()].filter((index) => index % 2 === 1);
  const up = odd.find((index) => key[index] + n <= 255)!;
  const down = odd.find((index) => index !== up && key[index] - n >= 0)!;

  const variant = Buffer.from(key);
  variant[up] += n;
  variant[down] -= n;

  return variant;
};

// A zone's DNSKEY RRset checked against its own keys, the way resolveDsChain
// checks it against the DS-linked ones.
const checkKeySet = ({
  ownerName = 'example',
  signerName = ownerName,
  keys,
  rrsigs,
  now = 1500,
}: {
  ownerName?: string;
  signerName?: string;
  keys: DnskeyData[];
  rrsigs: RrsigData[];
  now?: number;
}) =>
  checkRrsetSignatures({
    type: 'DNSKEY',
    rdatas: keys.map(encodeDnskey),
    rrsigs,
    ownerName,
    signerName,
    trustedKeys: keys,
    now,
  }).outcome;

const checkRoot = (overrides: { rrsig?: RrsigData; now?: number } = {}) =>
  checkKeySet({
    ownerName: '.',
    keys: ROOT_DNSKEYS,
    rrsigs: [overrides.rrsig ?? ROOT_DNSKEY_RRSIG],
    now: overrides.now ?? ROOT_NOW,
  });

describe('checkRrsetSignatures', () => {
  it('verifies the captured root DNSKEY RRSIG (RSASHA256)', () => {
    expect(checkRoot()).toBe('valid');
  });

  it('verifies the captured wsky.dev DNSKEY RRSIG (ECDSAP256SHA256)', () => {
    expect(
      checkKeySet({
        ownerName: 'wsky.dev',
        keys: WSKY_DNSKEYS,
        rrsigs: [WSKY_DNSKEY_RRSIG],
        now: WSKY_NOW,
      }),
    ).toBe('valid');
  });

  it('reports a signature past its expiration as expired', () => {
    expect(checkRoot({ now: ROOT_DNSKEY_RRSIG.expiration + 1 })).toBe(
      'expired',
    );
  });

  it('reports a signature before its inception as not yet valid', () => {
    expect(checkRoot({ now: ROOT_DNSKEY_RRSIG.inception - 1 })).toBe(
      'not-yet-valid',
    );
  });

  it('rejects a tampered signature', () => {
    const signature = Buffer.from(ROOT_DNSKEY_RRSIG.signature);
    signature[0] ^= 0xff;

    expect(checkRoot({ rrsig: { ...ROOT_DNSKEY_RRSIG, signature } })).toBe(
      'invalid',
    );
  });

  it('rejects a signature once a record is dropped from the RRset it covers', () => {
    expect(
      checkKeySet({
        ownerName: '.',
        keys: ROOT_DNSKEYS.slice(1),
        rrsigs: [ROOT_DNSKEY_RRSIG],
        now: ROOT_NOW,
      }),
    ).toBe('invalid');
  });

  it('rejects a signature made for another owner name', () => {
    expect(
      checkKeySet({
        ownerName: 'other.dev',
        signerName: 'wsky.dev',
        keys: WSKY_DNSKEYS,
        rrsigs: [WSKY_DNSKEY_RRSIG],
        now: WSKY_NOW,
      }),
    ).toBe('invalid');
  });

  it('rejects a signature that names another zone as its signer (RFC 4035 §5.3.1)', () => {
    const signer = generateSigner(13);
    const keys = [signer.dnskey];
    const rrsig = signDnskeyRrset('example', keys, signer, {
      ...WINDOW,
      signersName: 'other',
    });

    expect(checkKeySet({ keys, rrsigs: [rrsig] })).toBe('invalid');
  });

  it('rejects a valid signature with a wrong label count', () => {
    const signer = generateSigner(13);
    const keys = [signer.dnskey];
    const rrsig = signDnskeyRrset('example', keys, signer, {
      ...WINDOW,
      labels: 2,
    });

    expect(checkKeySet({ keys, rrsigs: [rrsig] })).toBe('invalid');
  });

  it('gives no weight to a signature whose key tag no trusted key has', () => {
    expect(checkRoot({ rrsig: { ...ROOT_DNSKEY_RRSIG, keyTag: 11111 } })).toBe(
      'unauthenticated-signer',
    );
  });

  it('gives no weight to a signature by a revoked key (RFC 5011) or one without the Zone Key flag', () => {
    const signer = generateSigner(13);

    for (const flags of [signer.dnskey.flags | 0x0080, 1]) {
      const dnskey = { ...signer.dnskey, flags };
      const keys = [dnskey];
      const rrsig = signDnskeyRrset(
        'example',
        keys,
        { ...signer, dnskey },
        WINDOW,
      );

      expect(checkKeySet({ keys, rrsigs: [rrsig] }), `flags ${flags}`).toBe(
        'unauthenticated-signer',
      );
    }
  });

  it('tries every key sharing the signer tag, so a legitimate collision verifies', () => {
    const signer = generateSigner(13);
    const decoy = {
      ...signer.dnskey,
      key: buildSameTagKey(signer.dnskey.key, 1),
    };
    const keys = [decoy, signer.dnskey];
    const rrsig = signDnskeyRrset('example', keys, signer, WINDOW);

    expect(getKeyTag(decoy)).toBe(getKeyTag(signer.dnskey));
    expect(checkKeySet({ keys, rrsigs: [rrsig] })).toBe('valid');
  });

  it('stops verifying after 8 checks when keys and RRSIGs share a key tag (KeyTrap)', () => {
    const base = { flags: 257, algorithm: 13, key: Buffer.alloc(64, 0x40) };
    const keys = Array.from({ length: 16 }, (_, n) => ({
      ...base,
      key: buildSameTagKey(base.key, n),
    }));
    const rrsigs = keys.map((_, n) => ({
      typeCovered: 'DNSKEY',
      algorithm: 13,
      labels: 1,
      originalTTL: 3600,
      ...WINDOW,
      keyTag: getKeyTag(base),
      signersName: 'example',
      signature: Buffer.alloc(64, n),
    }));

    expect(new Set(keys.map(getKeyTag)).size).toBe(1);
    vi.clearAllMocks();

    expect(checkKeySet({ keys, rrsigs })).toBe('invalid');
    expect(verifyWithDnskey).toHaveBeenCalledTimes(8);
    // Past the budget no RRset is encoded and no key tag computed again: one
    // encoding for the RRSIG that spent it, one tag per key.
    expect(encodeSignedData).toHaveBeenCalledTimes(1);
    expect(getKeyTag).toHaveBeenCalledTimes(16);
  });

  it('spends the check budget on the longest-lived RRSIG first, whatever the answer order', () => {
    const signer = generateSigner(13);
    const keys = [signer.dnskey];
    const genuine = signDnskeyRrset('example', keys, signer, {
      inception: 1000,
      expiration: 3000,
    });
    // Enough shorter-lived forgeries to spend the whole budget.
    const forged = Array.from({ length: 8 }, (_, n) => ({
      ...genuine,
      expiration: 2000 + n,
      signature: Buffer.alloc(64, n + 1),
    }));

    expect(checkKeySet({ keys, rrsigs: [...forged, genuine] })).toBe('valid');
    expect(checkKeySet({ keys, rrsigs: [genuine, ...forged] })).toBe('valid');
  });

  it('breaks ties between equal expirations by inception and signature bytes, not by the answer order', () => {
    const signer = generateSigner(13);
    const keys = [signer.dnskey];
    const genuine = signDnskeyRrset('example', keys, signer, {
      ...WINDOW,
      inception: 1200,
    });
    // Each sorts after the genuine RRSIG: 0xff is past any P-256 signature,
    // and a later inception goes before the signature bytes are compared.
    const forgeries = {
      'later signature bytes': { signature: Buffer.alloc(64, 0xff) },
      'earlier inception': { inception: 1000, signature: Buffer.alloc(64) },
    };

    for (const [difference, fields] of Object.entries(forgeries)) {
      // Enough forgeries to spend the whole budget.
      const forged = Array.from({ length: 8 }, () => ({
        ...genuine,
        ...fields,
      }));

      expect(
        checkKeySet({ keys, rrsigs: [...forged, genuine] }),
        difference,
      ).toBe('valid');
      expect(
        checkKeySet({ keys, rrsigs: [genuine, ...forged] }),
        difference,
      ).toBe('valid');
    }
  });

  it('verifies an RRset whose answer repeats a record', () => {
    const signer = generateSigner(13);
    const rrsig = signDnskeyRrset('example', [signer.dnskey], signer, WINDOW);

    expect(
      checkKeySet({ keys: [signer.dnskey, signer.dnskey], rrsigs: [rrsig] }),
    ).toBe('valid');
  });
});
