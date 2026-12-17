import { cacheLife } from 'next/cache';
import { connection } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';

import { getAllSponsors } from './sponsors';

const { manual } = vi.hoisted(() => ({
  manual: {
    id: 'manual',
    name: 'Manual sponsor',
    logoUrl: 'https://example.org/logo.png?v=2',
    url: 'https://example.org/?ref=domain-digger',
  },
}));

vi.mock('@/env', () => ({
  env: {
    GITHUB_TOKEN: 'test',
    GITHUB_SPONSORS_FEATURED_TIERS: ['featured'],
    SPONSORS: [manual],
  },
}));
vi.mock('next/server', () => ({ connection: vi.fn() }));
vi.mock('next/cache', () => ({ cacheLife: vi.fn() }));
vi.mock('evlog', () => ({ log: { warn: vi.fn() } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('configures exact manual logos and HTTPS GitHub avatars without fetching', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { default: config } = await import('../next.config');
  expect(fetch).not.toHaveBeenCalled();
  expect(config.images?.remotePatterns).toContainEqual(new URL(manual.logoUrl));
  expect(config.images?.remotePatterns).toContainEqual({
    protocol: 'https',
    hostname: 'avatars.githubusercontent.com',
    port: '',
    pathname: '/**',
  });
});

it('waits for a request before contacting GitHub', async () => {
  const request = Promise.withResolvers<void>();
  vi.mocked(connection).mockReturnValueOnce(request.promise);
  const fetch = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', fetch);

  const sponsors = getAllSponsors();
  expect(fetch).not.toHaveBeenCalled();
  request.resolve();
  await sponsors;
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([
  [
    'network failure',
    async () => {
      throw new Error('offline');
    },
  ],
  ['HTTP failure', async () => new Response(null, { status: 503 })],
  ['GraphQL failure', async () => Response.json({ errors: [{}] })],
  ['invalid JSON', async () => new Response('invalid')],
])('keeps manual sponsors on %s', async (_, fetch) => {
  vi.stubGlobal('fetch', fetch);
  expect(await getAllSponsors()).toEqual([manual]);
  expect(cacheLife).toHaveBeenCalledWith({ revalidate: 300 });
});

it('refreshes daily and adds only featured GitHub sponsors', async () => {
  const sponsorEntity = {
    login: 'example',
    name: null,
    avatarUrl: 'https://avatars.githubusercontent.com/u/123?v=4',
    url: 'https://github.com/example',
  };
  const nodes = ['featured', 'other'].map((id) => ({
    sponsorEntity,
    tier: { id },
  }));
  vi.stubGlobal('fetch', async () =>
    Response.json({
      data: { user: { sponsorshipsAsMaintainer: { nodes } } },
    }),
  );
  expect(await getAllSponsors()).toEqual([
    manual,
    {
      id: 'example',
      name: 'example',
      logoUrl: sponsorEntity.avatarUrl,
      url: 'https://github.com/example?ref=domain-digger',
    },
  ]);
  expect(cacheLife).toHaveBeenCalledWith({ revalidate: 86400 });
});
