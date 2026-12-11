import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { lookupRdap } from './rdap';
import { RdapRecord } from './rdap-record';

const fetchMock = vi.fn();

type Answer = () => Response | Promise<Response>;

const serve = (bootstrap: Answer, rdap: Answer) =>
  fetchMock.mockImplementation(async (url: string) =>
    url === 'https://data.iana.org/rdap/dns.json' ? bootstrap() : rdap(),
  );

const answerBootstrap =
  (...services: [tlds: string[], baseUrls: string[]][]): Answer =>
  () =>
    Response.json({ version: '1.0', services });

const answerDomain: Answer = () =>
  Response.json({ objectClassName: 'domain', ldhName: 'EXAMPLE.COM' });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe('lookupRdap', () => {
  it('asks the server the bootstrap file lists for the TLD', async () => {
    serve(
      answerBootstrap(
        [['net', 'com'], ['https://rdap.verisign.com/com/v1/']],
        [['dev'], ['https://pubapi.registry.google/rdap/']],
      ),
      answerDomain,
    );

    expect(await lookupRdap('example.com')).toEqual({
      status: 'found',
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

  it('asks an unlisted server for a TLD the bootstrap file omits', async () => {
    serve(
      answerBootstrap([['com'], ['https://rdap.verisign.com/com/v1/']]),
      answerDomain,
    );

    expect(await lookupRdap('example.de')).toMatchObject({ status: 'found' });

    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://rdap.denic.de/domain/example.de',
      expect.anything(),
    );
  });

  it('prefers the bootstrap entry over an unlisted server', async () => {
    serve(answerBootstrap([['de'], ['https://rdap.example/']]), answerDomain);
    await lookupRdap('example.de');

    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://rdap.example/domain/example.de',
      expect.anything(),
    );
  });

  it('is unsupported for a TLD with no known server', async () => {
    serve(
      answerBootstrap([['com'], ['https://rdap.verisign.com/com/v1/']]),
      answerDomain,
    );

    expect(await lookupRdap('example.gr')).toEqual({ status: 'unsupported' });

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://data.iana.org/rdap/dns.json',
      { next: { revalidate: 86400 }, signal: expect.any(AbortSignal) },
    );
  });

  it('is unsupported for a TLD the bootstrap file lists without a URL', async () => {
    serve(answerBootstrap([['gr'], ['']]), answerDomain);

    expect(await lookupRdap('example.gr')).toEqual({ status: 'unsupported' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('reads a 404 with an empty body as not found', async () => {
    serve(
      answerBootstrap([['com'], ['https://rdap.verisign.com/com/v1/']]),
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
    serve(
      answerBootstrap([['com'], ['https://rdap.verisign.com/com/v1/']]),
      rdap,
    );

    expect(await lookupRdap('example.com')).toEqual({ status: 'failed' });
  });

  it('tells a rate limit apart from a failure', async () => {
    serve(
      answerBootstrap([['com'], ['https://rdap.verisign.com/com/v1/']]),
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
      serve(bootstrap, answerDomain);

      expect(await lookupRdap('example.de')).toMatchObject({ status: 'found' });
      // Not "unsupported": a later try can read the file and find a server.
      expect(await lookupRdap('example.com')).toEqual({ status: 'failed' });
    },
  );
});
