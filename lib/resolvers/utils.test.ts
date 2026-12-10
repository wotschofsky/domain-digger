import { describe, expect, it } from 'vitest';

import { AuthoritativeResolver } from './authoritative';
import { CloudflareDoHResolver } from './cloudflare';
import { GoogleDoHResolver } from './google';
import { InternalDoHResolver } from './internal';
import { getResolverFromName } from './utils';

describe('getResolverFromName', () => {
  it('picks the Cloudflare DoH resolver for "cloudflare" without a location', () => {
    const resolver = getResolverFromName('cloudflare', undefined);
    expect(resolver).toBeInstanceOf(CloudflareDoHResolver);
  });

  it('picks the Google DoH resolver for "google" without a location', () => {
    const resolver = getResolverFromName('google', undefined);
    expect(resolver).toBeInstanceOf(GoogleDoHResolver);
  });

  it('falls back to the authoritative resolver for an unknown name without a location', () => {
    const resolver = getResolverFromName('unknown', undefined);
    expect(resolver).toBeInstanceOf(AuthoritativeResolver);
  });

  it('routes "cloudflare" with a location through the internal route of that region', () => {
    const resolver = getResolverFromName('cloudflare', 'sfo1');
    expect(resolver).toBeInstanceOf(InternalDoHResolver);
    expect(resolver).toHaveProperty('resolver', 'cloudflare');
    expect(resolver).toHaveProperty('location', 'sfo1');
  });

  it('routes "google" with a location through the internal route of that region', () => {
    const resolver = getResolverFromName('google', 'iad1');
    expect(resolver).toBeInstanceOf(InternalDoHResolver);
    expect(resolver).toHaveProperty('resolver', 'google');
    expect(resolver).toHaveProperty('location', 'iad1');
  });

  it('rejects an unknown name with a location instead of falling back', () => {
    expect(() => getResolverFromName('invalid', 'iad1')).toThrow(
      'Invalid resolver',
    );
  });
});
