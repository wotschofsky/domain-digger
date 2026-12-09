import { describe, expect, it } from 'vitest';

import { RFC_KEY } from './test-vectors';
import { getKeyTag } from './wire';

describe('getKeyTag', () => {
  it('computes the key tag of the RFC 4034 Appendix B example', () => {
    expect(getKeyTag(RFC_KEY)).toBe(60485);
  });

  it('reads an RSAMD5 tag off the key instead of summing it (Appendix B.1)', () => {
    const key = {
      flags: 256,
      algorithm: 1,
      key: Buffer.from([0x01, 0xaa, 0xbb, 0xcc]),
    };

    // The general checksum over this RDATA is 0xc177.
    expect(getKeyTag(key)).toBe(0xaabb);
  });
});
