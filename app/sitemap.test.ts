import { expect, it, vi } from 'vitest';

import generateSitemap from './sitemap';

vi.mock('next/cache', () => ({ cacheLife: vi.fn() }));
vi.mock('@/env', () => ({ env: { SITE_URL: 'https://example.com' } }));
vi.mock('@/lib/search', () => ({ getTopDomains: async () => ['example.com'] }));

it('keeps all landing pages but omits only map results', async () => {
  const paths = (await generateSitemap()).map(
    ({ url }) => new URL(url).pathname,
  );

  expect(paths.filter((path) => !path.startsWith('/lookup/')).sort()).toEqual([
    '/',
    '/certs',
    '/dnssec',
    '/map',
    '/subdomains',
    '/whois',
  ]);
  expect(
    paths
      .filter(
        (path) =>
          path === '/lookup/example.com' ||
          path.startsWith('/lookup/example.com/'),
      )
      .sort(),
  ).toEqual([
    '/lookup/example.com',
    '/lookup/example.com/certs',
    '/lookup/example.com/dnssec',
    '/lookup/example.com/subdomains',
    '/lookup/example.com/whois',
  ]);
  expect(paths).not.toContainEqual(
    expect.stringMatching(/^\/lookup\/.*\/map$/),
  );
});
