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
const renderPage = async (exact: Response, wildcard: Response) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValueOnce(exact).mockResolvedValueOnce(wildcard),
  );
  const page = await CertsResultsPage({ params: Promise.resolve({ domain }) });
  return renderToStaticMarkup(page);
};

const unavailable = () => new Response(null, { status: 503 });

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps exact matches when wildcard certificates are unavailable', async () => {
  const html = await renderPage(
    Response.json([{ name_value: domain }]),
    unavailable(),
  );
  expect(html).toContain(domain);
  expect(html).toContain('incomplete');
});

it('does not claim there are no certificates after a wildcard failure', async () => {
  const html = await renderPage(Response.json([]), unavailable());
  expect(html).toContain('incomplete');
  expect(html).not.toContain('No issued certificates');
});

it('surfaces exact lookup errors even when the wildcard succeeds', async () => {
  const wildcard = Response.json([{ name_value: '*.example.org' }]);
  await expect(renderPage(unavailable(), wildcard)).rejects.toThrow(
    'crt.sh is unavailable',
  );
});
