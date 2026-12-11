import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BaseDoHResolver,
  type DoHAnswer,
  type DoHResponse,
  INCOMPLETE_LOOKUP_ERROR,
} from './base-doh';

describe('BaseDoHResolver', () => {
  const fetchMock = vi.fn();

  class TestDoHResolver extends BaseDoHResolver {
    constructor() {
      super('https://dns.google/resolve', 'application/json');
    }
  }

  const mockDoHResponse = (
    answers: Partial<DoHAnswer>[] = [],
  ): DoHResponse => ({
    Status: 0,
    TC: false,
    Answer: answers.map((ans) => ({
      name: ans.name ?? 'example.com',
      type: ans.type ?? 1,
      TTL: ans.TTL ?? 300,
      data: ans.data ?? 'data',
    })),
  });

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('reads an answer of the requested type as a record, fetched uncached', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockDoHResponse([{ type: 1 }])),
      url: 'https://dns.google/resolve',
    });

    const resolver = new TestDoHResolver();
    const records = await resolver.resolveRecordType('example.com', 'A');

    expect(records).toEqual({
      records: [
        {
          name: 'example.com',
          type: 'A',
          TTL: 300,
          data: 'data',
        },
      ],
      trace: ['HTTPS GET https://dns.google/resolve -> answer: data'],
    });

    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://dns.google/resolve?name=example.com&type=A'),
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('reads an empty answer section as no records', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockDoHResponse([])),
      url: 'https://dns.google/resolve',
    });

    const resolver = new TestDoHResolver();
    const records = await resolver.resolveRecordType('example.com', 'A');

    expect(records).toEqual({
      records: [],
      trace: ['HTTPS GET https://dns.google/resolve -> answer: '],
    });
  });

  it('fails the lookup on an HTTP error with a DNS resolver message', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      url: 'https://dns.google/resolve',
    });

    const resolver = new TestDoHResolver();

    await expect(
      resolver.resolveRecordType('example.com', 'A'),
    ).rejects.toThrow(/DNS resolver/);
  });

  it('keeps aliases and TTLs in raw answers while filtering records by type', async () => {
    const answers = [
      { name: 'example.com', type: 5, TTL: 30, data: 'alias.example.' },
      { name: 'alias.example', type: 16, TTL: 300, data: '"some TXT"' },
      { name: 'alias.example', type: 65000, TTL: 300, data: 'unknown type' },
    ];

    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ Status: 0, Answer: answers }),
      url: 'https://cloudflare-dns.com/dns-query',
    });

    const resolver = new TestDoHResolver();

    expect(
      (await resolver.resolveAnswers('example.com', 'TXT')).answers,
    ).toEqual(answers);

    expect(
      (await resolver.resolveRecordType('example.com', 'TXT')).records,
    ).toEqual([
      { name: 'alias.example', type: 'TXT', TTL: 300, data: '"some TXT"' },
    ]);
  });

  it.each([{ Status: 0 }, { Status: 3 }])(
    'reads %j as an empty answer, not a failure',
    async (body) => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: async () => body,
        url: 'https://cloudflare-dns.com/dns-query',
      });

      const resolver = new TestDoHResolver();

      expect(await resolver.resolveRecordType('example.com', 'TXT')).toEqual({
        records: [],
        trace: ['HTTPS GET https://cloudflare-dns.com/dns-query -> no answer'],
      });
    },
  );

  it('preserves aliases when NXDOMAIN describes the end of a CNAME chain', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        ...mockDoHResponse(),
        Status: 3,
        Answer: [
          { name: 'example.com', type: 5, TTL: 300, data: 'missing.example.' },
        ],
      }),
      url: 'https://cloudflare-dns.com/dns-query',
    });

    const resolver = new TestDoHResolver();
    const result = await resolver.resolveAnswers('example.com', 'CNAME');

    expect(result.rcode).toBe(3);

    expect(result.answers).toEqual([
      { name: 'example.com', type: 5, TTL: 300, data: 'missing.example.' },
    ]);

    expect(
      (await resolver.resolveRecordType('example.com', 'CNAME')).records,
    ).toEqual([
      {
        name: 'example.com',
        type: 'CNAME',
        TTL: 300,
        data: 'missing.example.',
      },
    ]);
  });

  it.each([
    { Status: 1 },
    { Status: 2 },
    { Status: 5 },
    { Status: 0, TC: true },
    {},
    { Status: '0' },
    {
      Status: 0,
      Answer: [{ name: 'example.com', type: 16, TTL: -1, data: 'bad' }],
    },
    {
      Status: 0,
      Answer: [{ name: 'example.com', type: 'TXT', TTL: 300, data: 'bad' }],
    },
    {
      Status: 0,
      Answer: [{ name: 'example.com', type: 16, TTL: 300, data: null }],
    },
  ])('rejects DNS errors and malformed responses: %j', async (body) => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => body,
      url: 'https://cloudflare-dns.com/dns-query',
    });

    const resolver = new TestDoHResolver();

    await expect(
      resolver.resolveAnswers('example.com', 'TXT'),
    ).rejects.toThrow();

    await expect(
      resolver.resolveRecordType('example.com', 'TXT'),
    ).rejects.toThrow();
  });

  it('marks a type the resolver cannot answer as failed, not empty', async () => {
    fetchMock.mockImplementation(async (url: URL) => ({
      ok: true,
      json: async () =>
        url.searchParams.get('type') === 'TXT'
          ? { Status: 2 }
          : mockDoHResponse([{ type: 1 }]),
      url: url.href,
    }));

    const resolver = new TestDoHResolver();

    const results = await resolver.resolveRecordTypes('example.com', [
      'A',
      'TXT',
    ]);

    expect(results.A.records).toHaveLength(1);

    expect(results.TXT).toEqual({
      records: [],
      trace: [],
      error: INCOMPLETE_LOOKUP_ERROR,
    });
  });

  it.each([{ Status: 2 }, { Status: 0, TC: true }])(
    'reads an RRSIG lookup the resolver cannot answer as empty: %j',
    async (body) => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: async () => body,
        url: 'https://dns.google/resolve?name=example.com&type=RRSIG',
      });

      const resolver = new TestDoHResolver();
      const result = await resolver.resolveRecordType('example.com', 'RRSIG');

      expect(result.records).toEqual([]);
      expect(result.error).toBeUndefined();

      expect(result.trace).toEqual([
        expect.stringMatching(/type=RRSIG -> (DNS status 2|Truncated)/),
      ]);
    },
  );

  it('still fails an RRSIG lookup the resolver could not be reached for', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      url: 'https://dns.google/resolve',
    });

    const resolver = new TestDoHResolver();

    await expect(
      resolver.resolveRecordType('example.com', 'RRSIG'),
    ).rejects.toThrow();
  });

  it('still fails a lookup where only RRSIG came back, and empty', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ Status: 2 }),
      url: 'https://dns.google/resolve',
    });

    const resolver = new TestDoHResolver();

    await expect(
      resolver.resolveRecordTypes('example.com', ['A', 'RRSIG']),
    ).rejects.toMatchObject({ payload: INCOMPLETE_LOOKUP_ERROR });
  });

  it.each([
    [400, false],
    [429, true],
    [503, true],
  ])('marks HTTP %i as retryable=%s', async (status, retryable) => {
    fetchMock.mockResolvedValue({
      ok: false,
      status,
      statusText: 'Failure',
      url: 'https://cloudflare-dns.com/dns-query',
    });

    const resolver = new TestDoHResolver();

    await expect(
      resolver.resolveRecordType('example.com', 'TXT'),
    ).rejects.toMatchObject({
      payload: { retryable },
      cause: { message: expect.stringContaining(`HTTP ${status}`) },
    });
  });

  it("rejects with an error carrying the transport failure's message, such as an abort", async () => {
    fetchMock.mockRejectedValue(new DOMException('Cancelled', 'AbortError'));
    const resolver = new TestDoHResolver();

    await expect(resolver.resolveAnswers('example.com', 'TXT')).rejects.toThrow(
      'Cancelled',
    );
  });
});
