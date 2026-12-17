// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

import CertsResultsPage from './page';

vi.mock('@/lib/search', () => ({ recordLookupAfter: async () => {} }));
vi.mock('./_components/table', () => ({
  CertsTable: ({ certs }: { certs: { name_value: string }[] }) => (
    <div>{certs.map((cert) => cert.name_value).join(', ')}</div>
  ),
}));

const domain = 'www.example.org';
const renderPage = async () =>
  renderToStaticMarkup(
    await CertsResultsPage({ params: Promise.resolve({ domain }) }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps exact matches when wildcard certificates are unavailable', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json([{ name_value: domain }]))
      .mockResolvedValueOnce(new Response(null, { status: 503 })),
  );

  const html = await renderPage();
  expect(html).toContain(domain);
  expect(html).toContain('incomplete');
});

it('does not claim there are no certificates after a wildcard failure', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json([]))
      .mockRejectedValueOnce(new Error('offline')),
  );

  const html = await renderPage();
  expect(html).toContain('incomplete');
  expect(html).not.toContain('No issued certificates');
});

it('surfaces exact lookup errors even when the wildcard succeeds', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json([{ name_value: '*.example.org' }])),
  );

  await expect(renderPage()).rejects.toThrow('crt.sh is unavailable');
});
