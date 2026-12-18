import { RECORD_INSIGHTS } from './data';
import { getIpProviders } from './ips';
import type { ResolverMultiResponse } from './resolvers/base';

export type RecordContextEntry = {
  description: string;
  url?: string;
};

export const getRecordContextEntries = async (
  records: ResolverMultiResponse,
) => {
  const allSubvalues: Record<string, RecordContextEntry[]> = {};

  const addresses = [...records.A.records, ...records.AAAA.records];
  const providers = new Map<string, string[]>();
  await Promise.all(
    addresses.map(async ({ data }) => {
      providers.set(data, await getIpProviders(data));
    }),
  );

  const flatRecords = Object.values(records).flatMap((r) => r.records);
  for (const record of flatRecords) {
    const subvalues: RecordContextEntry[] = [];

    const normalizedRecord = record.data.endsWith('.')
      ? record.data.slice(0, -1)
      : record.data;

    const possibleInsights = RECORD_INSIGHTS[record.type];
    for (const insight of possibleInsights) {
      if (insight.test.test(normalizedRecord)) {
        subvalues.push(insight);
      }
    }

    for (const description of providers.get(record.data) ?? []) {
      subvalues.push({ description });
    }

    if (subvalues.length > 0) {
      allSubvalues[record.data] = subvalues;
    }
  }

  return allSubvalues;
};
