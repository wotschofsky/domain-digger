// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { recordLookupAfter } from '@/lib/search';
import { findSubdomains } from '@/lib/subdomains';

import SubdomainsResultsPage from './page';

const requestHeaders = vi.hoisted(() => new Headers());
vi.mock('next/headers', () => ({ headers: async () => requestHeaders }));
vi.mock('@/lib/search', () => ({ recordLookupAfter: vi.fn() }));
vi.mock('@/lib/subdomains', () => ({ findSubdomains: vi.fn() }));
vi.mock('./_components/table', () => ({}));

beforeEach(() => {
  vi.clearAllMocks();
});

const renderPage = async (userAgent: string) => {
  requestHeaders.set('user-agent', userAgent);
  return renderToStaticMarkup(
    await SubdomainsResultsPage({
      params: Promise.resolve({ domain: 'example.com' }),
    }),
  );
};

it('blocks bots before starting subfinder or recording a lookup', async () => {
  expect(await renderPage('Googlebot')).toContain('Bot or crawler detected!');
  expect(findSubdomains).not.toHaveBeenCalled();
  expect(recordLookupAfter).not.toHaveBeenCalled();
});

it('runs discovery for browsers', async () => {
  vi.mocked(findSubdomains).mockResolvedValue({
    results: [],
    discoveryIncomplete: false,
    detailsReduced: false,
    detailedResultsLimit: 100,
  });
  await renderPage(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  );
  expect(findSubdomains).toHaveBeenCalledWith('example.com');
  expect(recordLookupAfter).toHaveBeenCalledWith(
    'example.com',
    'subdomains',
    false,
  );
});
