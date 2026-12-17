import { inspect } from 'node:util';

import { log } from 'evlog';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { insertRows, query } from './bigquery';
import { recordLookup } from './search';

vi.mock('@/env', () => ({
  env: {
    GOOGLE_SERVICE_KEY_B64: Buffer.from('{"project_id":"test"}').toString(
      'base64',
    ),
    BIGQUERY_DATASET: 'test',
  },
}));
vi.mock('web-auth-library/google', () => ({
  getAccessToken: async () => 'token',
}));
vi.mock('evlog', () => ({ log: { error: vi.fn() } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('BigQuery inserts', () => {
  it.each([
    Response.json({
      insertErrors: [
        { index: 0, errors: [{ message: 'Invalid private.example' }] },
      ],
    }),
    new Response('Invalid private.example', { status: 400 }),
  ])(
    'logs a failed lookup without row data on HTTP $status',
    async (response) => {
      vi.stubGlobal('fetch', async () => response);

      await recordLookup({
        domain: 'private.example',
        lookupType: 'dns',
        hasResults: true,
        ip: '192.0.2.1',
        userAgent: null,
        isBot: false,
      });

      expect(log.error).toHaveBeenCalledWith({
        message: 'bigquery_insert_failed',
        error: expect.any(Error),
      });
      const logged = inspect(vi.mocked(log.error).mock.calls, { depth: null });
      expect(logged).not.toMatch(/private\.example|192\.0\.2\.1/);
      if (!response.ok) {
        expect(logged).toContain('Failed to insert data into BigQuery: 400');
      }
    },
  );

  it('accepts a successful insert', async () => {
    vi.stubGlobal('fetch', async () => Response.json({}));
    await expect(
      insertRows({
        datasetName: 'test',
        tableName: 'lookups',
        rows: [{ domain: 'example.com' }],
      }),
    ).resolves.toBeUndefined();
  });
});

describe('BigQuery queries', () => {
  it('rejects unfinished jobs with a retryable error', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ jobComplete: false }));
    await expect(query({ query: 'SELECT 1' })).rejects.toMatchObject({
      name: 'UserFacingError',
      payload: { retryable: true },
    });
  });

  it('returns an empty list for a completed query without rows', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ jobComplete: true, totalRows: '0' }),
    );
    await expect(query({ query: 'SELECT 1 WHERE FALSE' })).resolves.toEqual([]);
  });
});
