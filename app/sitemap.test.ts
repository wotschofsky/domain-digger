import { expect, it, vi } from 'vitest';

import generateSitemap from './sitemap';

vi.mock('next/cache', () => ({ cacheLife: vi.fn() }));
vi.mock('@/env', () => ({ env: { SITE_URL: 'https://example.com' } }));
vi.mock('@/lib/search', () => ({ getTopDomains: async () => ['example.com'] }));

it('lists the map landing page but skips bot-blocked map results', async () => {
  const paths = (await generateSitemap()).map(
    ({ url }) => new URL(url).pathname,
  );

  expect(paths).toContain('/map');
  expect(paths).toContain('/lookup/example.com/subdomains');
  expect(paths).not.toContainEqual(
    expect.stringMatching(/^\/lookup\/.*\/map$/),
  );
});
