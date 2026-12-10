import { describe, expect, it, vi } from 'vitest';

import { keepResolverParams } from './lookup-features';

describe('keepResolverParams', () => {
  it('carries the resolver and location over to the new link', () => {
    expect(
      keepResolverParams('/lookup/b.com', '?resolver=google&location=fra1'),
    ).toBe('/lookup/b.com?resolver=google&location=fra1');
  });

  it('leaves params other than the resolver selection behind', () => {
    expect(
      keepResolverParams('/lookup/b.com/whois', 'force&ref=bookmarklet'),
    ).toBe('/lookup/b.com/whois');
  });

  it('carries a resolver over without a location', () => {
    expect(keepResolverParams('/lookup/b.com', 'resolver=cloudflare')).toBe(
      '/lookup/b.com?resolver=cloudflare',
    );
  });

  it('keeps the params in Safari 16.4, Chrome 111 and Firefox 111, which lack URLSearchParams.size', () => {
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
