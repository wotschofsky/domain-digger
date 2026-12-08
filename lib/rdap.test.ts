import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { lookupRdap, RdapRateLimitError } from './rdap';

const fetchMock = vi.fn();

type Answer = () => Response | Promise<Response>;

// Serve the bootstrap file from `bootstrap` and every RDAP query from `rdap`.
const serve = (bootstrap: Answer, rdap: Answer) =>
  fetchMock.mockImplementation(async (url: string) =>
    url === 'https://data.iana.org/rdap/dns.json' ? bootstrap() : rdap(),
  );

const services =
  (...services: [tlds: string[], baseUrls: string[]][]): Answer =>
  () =>
    Response.json({ version: '1.0', services });

const domainObject: Answer = () =>
  Response.json({ objectClassName: 'domain', ldhName: 'EXAMPLE.COM' });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('lookupRdap', () => {
  it('asks the server the bootstrap file lists for the TLD', async () => {
    serve(
      services(
        [['net', 'com'], ['https://rdap.verisign.com/com/v1/']],
        [['dev'], ['https://pubapi.registry.google/rdap/']],
      ),
      domainObject,
    );
    expect(await lookupRdap('example.com')).toEqual({
      status: 'found',
      server: 'https://rdap.verisign.com/com/v1/',
      domain: { objectClassName: 'domain', ldhName: 'EXAMPLE.COM' },
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://rdap.verisign.com/com/v1/domain/example.com',
      {
        headers: { Accept: 'application/rdap+json' },
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      },
    );
  });

  it('asks an unlisted server for a TLD the bootstrap file omits', async () => {
    serve(
      services([['com'], ['https://rdap.verisign.com/com/v1/']]),
      domainObject,
    );
    expect(await lookupRdap('example.de')).toMatchObject({
      status: 'found',
      server: 'https://rdap.denic.de/',
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://rdap.denic.de/domain/example.de',
      expect.anything(),
    );
  });

  it('prefers the bootstrap entry over an unlisted server', async () => {
    serve(services([['de'], ['https://rdap.example/']]), domainObject);
    expect(await lookupRdap('example.de')).toMatchObject({
      status: 'found',
      server: 'https://rdap.example/',
    });
  });

  it('is unsupported for a TLD with no known server', async () => {
    serve(
      services([['com'], ['https://rdap.verisign.com/com/v1/']]),
      domainObject,
    );
    expect(await lookupRdap('example.gr')).toEqual({ status: 'unsupported' });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://data.iana.org/rdap/dns.json',
      { next: { revalidate: 86400 }, signal: expect.any(AbortSignal) },
    );
  });

  it('reads a 404 with an empty body as not found', async () => {
    serve(
      services([['com'], ['https://rdap.verisign.com/com/v1/']]),
      () => new Response(null, { status: 404 }),
    );
    expect(await lookupRdap('example.com')).toEqual({
      status: 'not-found',
      server: 'https://rdap.verisign.com/com/v1/',
    });
  });

  it.each<[string, Answer]>([
    ['a server error', () => new Response(null, { status: 500 })],
    [
      'a timeout',
      () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      },
    ],
    [
      'an error body sent with a 200',
      () => Response.json({ errorCode: 404, title: 'Not Found' }),
    ],
    ['a body that is not JSON', () => new Response('<html></html>')],
  ])('rejects on %s', async (_, rdap) => {
    serve(services([['com'], ['https://rdap.verisign.com/com/v1/']]), rdap);
    await expect(lookupRdap('example.com')).rejects.toBeInstanceOf(Error);
  });

  it('rejects on a rate limit in a way callers can tell apart', async () => {
    serve(
      services([['com'], ['https://rdap.verisign.com/com/v1/']]),
      () => new Response(null, { status: 429 }),
    );
    await expect(lookupRdap('example.com')).rejects.toBeInstanceOf(
      RdapRateLimitError,
    );
  });

  it('rejects on a server error as an ordinary failure', async () => {
    serve(
      services([['com'], ['https://rdap.verisign.com/com/v1/']]),
      () => new Response(null, { status: 500 }),
    );
    await expect(lookupRdap('example.com')).rejects.not.toBeInstanceOf(
      RdapRateLimitError,
    );
  });

  it.each<[string, Answer]>([
    [
      'cannot be reached',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['answers with an error', () => new Response(null, { status: 503 })],
    ['is not JSON', () => new Response('<html></html>')],
  ])(
    'knows only the unlisted servers when the bootstrap file %s',
    async (_, bootstrap) => {
      serve(bootstrap, domainObject);
      expect(await lookupRdap('example.de')).toMatchObject({
        status: 'found',
        server: 'https://rdap.denic.de/',
      });
      expect(await lookupRdap('example.com')).toEqual({
        status: 'unsupported',
      });
    },
  );
});
