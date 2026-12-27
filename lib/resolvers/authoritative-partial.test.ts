// @vitest-environment node
import type { Answer, DecodedPacket } from 'dns-packet';
import { log } from 'evlog';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthoritativeResolver } from './authoritative';
import type { RecordType } from './base';

const buildReply = (
  name: string,
  type: RecordType,
  answers: Answer[] = [],
  rcode = 'NOERROR',
): DecodedPacket =>
  ({
    type: 'response',
    id: 1,
    questions: [{ name, type }],
    answers,
    authorities: [],
    additionals: [],
    rcode,
    flag_aa: true,
  }) as unknown as DecodedPacket;

const buildAddress = (name: string, data = '203.0.113.10'): Answer => ({
  name,
  type: 'A',
  ttl: 300,
  data,
});

// evlog JSON-stringifies events in production, so only what survives a JSON
// round-trip reaches the log.
const getLoggedFailures = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls
    .map(([event]) => JSON.parse(JSON.stringify(event)))
    .filter((event) => event.message === 'record_type_lookup_failed');

describe('AuthoritativeResolver partial results', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the A records and fails only the refused PTR lookup: not retryable, logged as a warning', async () => {
    const logWarn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const logError = vi.spyOn(log, 'error').mockImplementation(() => {});

    const resolver = new AuthoritativeResolver({
      rootServers: async () => ['192.0.2.1'],
      udpTransport: async ({ domain, recordType }) =>
        recordType === 'A'
          ? buildReply(domain, recordType, [buildAddress(domain)])
          : buildReply(domain, recordType, [], 'REFUSED'),
    });

    const result = await resolver.resolveRecordTypes('example.com', [
      'A',
      'PTR',
    ]);

    expect(result.A.records[0].data).toBe('203.0.113.10');
    expect(result.A.error).toBeUndefined();

    expect(result.PTR).toMatchObject({
      records: [],
      error: { retryable: false },
    });

    expect(result.PTR.error?.title).toBeTruthy();

    expect(JSON.parse(JSON.stringify(result)).PTR.error).toEqual(
      result.PTR.error,
    );

    expect(getLoggedFailures(logError)).toEqual([]);

    expect(getLoggedFailures(logWarn)).toEqual([
      expect.objectContaining({
        domain: 'example.com',
        recordType: 'PTR',
        error: expect.objectContaining({
          message: 'Authoritative DNS servers refused the query',
          stack: expect.any(String),
          cause: expect.stringContaining('192.0.2.1'),
        }),
      }),
    ]);
  });
});
