import { describe, expect, it, vi } from 'vitest';

import { keepResolverParams } from './lookup-features';

describe('keepResolverParams', () => {
  it('keeps the resolver and location on the new link', () => {
    expect(
      keepResolverParams('/lookup/b.com', '?resolver=google&location=fra1'),
    ).toBe('/lookup/b.com?resolver=google&location=fra1');
  });

  it('drops unrelated params, leaving the bare path', () => {
    expect(
      keepResolverParams('/lookup/b.com/whois', 'force&ref=bookmarklet'),
    ).toBe('/lookup/b.com/whois');
  });

  it('keeps a resolver without a location', () => {
    expect(keepResolverParams('/lookup/b.com', 'resolver=cloudflare')).toBe(
      '/lookup/b.com?resolver=cloudflare',
    );
  });

  // Safari 16.4, Chrome 111 and Firefox 111 lack URLSearchParams.size
  it('keeps the resolver params when URLSearchParams.size reads undefined', () => {
    const size = vi
      .spyOn(URLSearchParams.prototype, 'size', 'get')
      .mockReturnValue(undefined as unknown as number);

    try {
      expect(
        keepResolverParams('/lookup/b.com', 'resolver=google&location=fra1'),
      ).toBe('/lookup/b.com?resolver=google&location=fra1');
    } finally {
      size.mockRestore();
    }
  });
});
