import { getAccessToken } from 'web-auth-library/google';

import { env } from '@/env';

import { UserFacingError } from './user-facing-error';

const credentials = env.GOOGLE_SERVICE_KEY_B64
  ? (JSON.parse(
      Buffer.from(env.GOOGLE_SERVICE_KEY_B64, 'base64').toString(),
    ) as {
      type: 'service_account';
      project_id: string;
      private_key: string;
      client_email: string;
    })
  : null;

export const insertRows = async ({
  datasetName,
  tableName,
  rows,
}: {
  datasetName: string;
  tableName: string;
  rows: Record<string, unknown>[];
}): Promise<void> => {
  const accessToken = await getAccessToken({
    // @ts-expect-error credentials can be null; callers check bigquery first
    credentials: credentials,
    scope: 'https://www.googleapis.com/auth/cloud-platform',
  });

  const response = await fetch(
    `https://bigquery.googleapis.com/bigquery/v2/projects/${
      credentials!.project_id
    }/datasets/${datasetName}/tables/${tableName}/insertAll`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        rows: rows.map((row) => ({ json: row })),
      }),
    },
  );

  if (!response.ok) {
    throw new UserFacingError(
      {
        title: 'BigQuery is unavailable',
        description:
          'BigQuery returned an error and may be temporarily down. Please try again shortly.',
        retryable: true,
      },
      {
        cause: new Error(
          `Failed to insert data into BigQuery: ${response.status}`,
        ),
      },
    );
  }

  // BigQuery can echo private row values in error messages.
  const { insertErrors }: { insertErrors?: unknown[] } = await response.json();
  if (insertErrors?.length) {
    throw new Error(
      `BigQuery insert failed for ${insertErrors.length} of ${rows.length} rows`,
    );
  }
};

type BigQueryResult = {
  jobComplete: boolean;
  schema: { fields: { name: string }[] };
  rows?: { f: { v: unknown }[] }[];
};

export const query = async <T extends Record<string, unknown>>({
  query,
  params,
}: {
  query: string;
  params?: Record<string, string>;
}): Promise<T[]> => {
  const accessToken = await getAccessToken({
    // @ts-expect-error credentials can be null; callers check bigquery first
    credentials: credentials,
    scope: 'https://www.googleapis.com/auth/bigquery',
  });

  const queryParameters = params
    ? Object.keys(params).map((key) => ({
        name: key,
        parameterType: {
          type: typeof params[key] === 'number' ? 'INT64' : 'STRING',
        },
        parameterValue: { value: params[key] },
      }))
    : [];

  const response = await fetch(
    `https://bigquery.googleapis.com/bigquery/v2/projects/${
      credentials!.project_id
    }/queries`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        kind: 'bigquery#queryRequest',
        useLegacySql: false,
        location: env.BIGQUERY_LOCATION,
        query,
        parameterMode: 'NAMED',
        queryParameters,
      }),
    },
  );

  if (!response.ok) {
    const errorBody = await response.text();

    throw new UserFacingError(
      {
        title: 'BigQuery is unavailable',
        description:
          'BigQuery returned an error and may be temporarily down. Please try again shortly.',
        retryable: true,
      },
      {
        cause: new Error(
          `Failed to execute query in BigQuery: ${response.status} ${errorBody}`,
        ),
      },
    );
  }

  const { jobComplete, schema, rows }: BigQueryResult = await response.json();

  if (!jobComplete) {
    throw new UserFacingError({
      title: 'BigQuery is still running the query',
      description: 'The results are not ready yet. Please try again shortly.',
      retryable: true,
    });
  }

  if (!rows) {
    return [];
  }

  // Callers supply the row type for the columns selected by their query.
  return rows.map(
    (row) =>
      Object.fromEntries(
        row.f.map((field, index) => [schema.fields[index].name, field.v]),
      ) as T,
  );
};

export const bigquery = credentials && {
  projectId: credentials.project_id,
  insertRows,
  query,
};
