import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { lookupRdap } from './rdap';
import { RdapRecord } from './rdap-record';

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
      server: 'rdap.verisign.com',
      record: expect.any(RdapRecord),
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

  it('finds the server for a name in upper case', async () => {
    serve(
      services([['com'], ['https://rdap.verisign.com/com/v1/']]),
      domainObject,
    );
    expect(await lookupRdap('Example.COM')).toMatchObject({ status: 'found' });
  });

  it('asks an unlisted server for a TLD the bootstrap file omits', async () => {
    serve(
      services([['com'], ['https://rdap.verisign.com/com/v1/']]),
      domainObject,
    );
    expect(await lookupRdap('example.de')).toMatchObject({ status: 'found' });
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://rdap.denic.de/domain/example.de',
      expect.anything(),
    );
  });

  it('prefers the bootstrap entry over an unlisted server', async () => {
    serve(services([['de'], ['https://rdap.example/']]), domainObject);
    await lookupRdap('example.de');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://rdap.example/domain/example.de',
      expect.anything(),
    );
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

  it('is unsupported for a TLD the bootstrap file lists without a URL', async () => {
    serve(services([['gr'], ['']]), domainObject);
    expect(await lookupRdap('example.gr')).toEqual({ status: 'unsupported' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('reads a 404 with an empty body as not found', async () => {
    serve(
      services([['com'], ['https://rdap.verisign.com/com/v1/']]),
      () => new Response(null, { status: 404 }),
    );
    expect(await lookupRdap('example.com')).toEqual({ status: 'not-found' });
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
  ])('fails without rejecting on %s', async (_, rdap) => {
    serve(services([['com'], ['https://rdap.verisign.com/com/v1/']]), rdap);
    expect(await lookupRdap('example.com')).toEqual({ status: 'failed' });
  });

  it('tells a rate limit apart from a failure', async () => {
    serve(
      services([['com'], ['https://rdap.verisign.com/com/v1/']]),
      () => new Response(null, { status: 429 }),
    );
    expect(await lookupRdap('example.com')).toEqual({ status: 'rate-limited' });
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
    'asks only the unlisted servers, and fails for other TLDs, when the bootstrap file %s',
    async (_, bootstrap) => {
      serve(bootstrap, domainObject);
      expect(await lookupRdap('example.de')).toMatchObject({ status: 'found' });
      // Not "unsupported": a later try can read the file and find a server.
      expect(await lookupRdap('example.com')).toEqual({ status: 'failed' });
    },
  );
});
