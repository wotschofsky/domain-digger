// @vitest-environment node
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';

import { config, proxy } from './proxy';

const origin = 'https://digger.tools';

describe('lookup proxy', () => {
  it.each([
    ['/lookup/not-a-domain', {}],
    ['/lookup/example..com/whois?_rsc', { rsc: '1' }],
    ['/lookup/example.com%2Ffoo/certs', {}],
    ['/lookup/example.com%3Ffoo', {}],
    ['/lookup/example.com%23foo', {}],
    ['/lookup/example.com%5Cfoo', {}],
    ['/lookup/example%252Ecom', {}],
    ['/lookup/example.com%09', {}],
    ['/lookup/xn--a.com', {}],
    ['/lookup/xn---bba.com', {}],
    ['/lookup/xn--a.xn--bcher-kva.de', {}],
    ['/lookup/%FF', {}],
    ['/lookup/example.com..', {}],
  ] as const)('rewrites %s outside the lookup tree', async (path, headers) => {
    const url = origin + path;
    expect(unstable_doesMiddlewareMatch({ config, url, headers })).toBe(true);
    const response = await proxy(new NextRequest(url, { headers }));
    expect(response).toMatchObject({ status: 404 });
    expect(response.headers.get('x-middleware-rewrite')).toBe(
      origin + '/lookup/invalid-domain',
    );
  });

  it.each([
    'com',
    'xn--fiqs8s',
    'xn--bba.com',
    '*.xn--bcher-kva.de.',
    '*.example.com',
    '_dmarc.example.com.',
    'example%2Ecom',
  ])('passes through %s', async (domain) => {
    const response = await proxy(new NextRequest(origin + '/lookup/' + domain));
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });

  it.each([
    ['bücher.de', 'xn--bcher-kva.de'],
    ['ｅxample.com', 'example.com'],
  ])('keeps the tab and query when normalizing %s', async (domain, ascii) => {
    const response = await proxy(
      new NextRequest(origin + '/lookup/' + domain + '/whois?x=1'),
    );
    expect(response.headers.get('location')).toBe(
      origin + '/lookup/' + ascii + '/whois?x=1',
    );
  });

  it('lets the 404 page render without another rewrite', async () => {
    const response = await proxy(
      new NextRequest(origin + '/lookup/invalid-domain'),
    );
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });

  it('keeps the search shortcut', async () => {
    const response = await proxy(
      new NextRequest(origin + '/?q=example.com&x=1'),
    );
    expect(response.headers.get('location')).toBe(
      origin + '/lookup/example.com?x=1',
    );
  });
});

// A static rewrite can turn a proxy 404 into a 200 only in production.
// Run against next start with LOOKUP_TEST_ORIGIN=http://localhost:3000.
const server = process.env.LOOKUP_TEST_ORIGIN;
it.runIf(server).each([
  ['/lookup/not-a-domain', {}, 'text/html'],
  ['/lookup/example..com/whois?_rsc', { rsc: '1' }, 'text/x-component'],
] as const)(
  'serves the invalid-domain screen for %s',
  async (path, headers, type) => {
    const response = await fetch(new URL(path, server), {
      headers,
      redirect: 'manual',
    });
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain(type);
    expect(await response.text()).toContain('Not a valid domain');
  },
);
