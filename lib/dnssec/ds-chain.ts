import type { Answer, DnskeyData, DsData, RrsigData } from 'dns-packet';

import { type RecordType, toCanonicalDnsName } from '@/lib/resolvers/base';
import { UserFacingError } from '@/lib/user-facing-error';

import { linkKeys } from './ds';
import { checkRrsetSignatures, type RrsetSignatureCheck } from './rrsig';
import { encodeDnskey } from './wire';

export type DsChainVerdict =
  | 'intact'
  | 'unsigned'
  | 'mismatch'
  // A DS links a key, but that key has not validly signed the zone's DNSKEY
  // RRset: missing, expired, not yet valid, forged, or signed only by a key no
  // DS links.
  | 'bad-signature';

export type DsChainZone = {
  name: string;
  keys: DnskeyData[];
  dsRecords: Array<DsData & { matched: boolean }>;
  // What the RRSIGs over the DNSKEY RRset establish. Only set while the chain
  // above is intact and a DS links a key: elsewhere no key is trusted to check
  // against.
  keySignature?: RrsetSignatureCheck;
  // The chain down to this zone, so every zone below a break carries it.
  status: DsChainVerdict;
};

export type DsChain = {
  // Lowercased, without a trailing dot. When it is not a zone apex (a host, a
  // wildcard), the last zone is the one it lives in.
  name: string;
  zones: DsChainZone[];
  verdict: DsChainVerdict;
  breakAt?: string;
};

export type DsChainQuery = (
  name: string,
  type: Extract<RecordType, 'SOA' | 'DNSKEY' | 'DS'>,
) => Promise<{
  // Decoded records of the queried type, owned by the queried name.
  answers: Answer[];
  // Tells NXDOMAIN from NODATA for the queried name.
  rcode?: string;
  // The zone cut whose servers answered: the deepest delegation followed, '.'
  // for the root.
  zone: string;
  // RRSIGs over the answered RRset, which servers only send when the query
  // sets the DNSSEC OK bit.
  coveringRrsigs?: RrsigData[];
}>;

export class DsChainNameNotFoundError extends Error {}

// IANA root trust anchors: KSK-2017 and KSK-2024.
// https://data.iana.org/root-anchors/root-anchors.xml
const ROOT_ANCHORS: DsData[] = [
  {
    keyTag: 20326,
    algorithm: 8,
    digestType: 2,
    digest: Buffer.from(
      'E06D44B80B8F1D39A95C0B0D7C65D08458E880409BBC683457104237C7F8EC8D',
      'hex',
    ),
  },
  {
    keyTag: 38696,
    algorithm: 8,
    digestType: 2,
    digest: Buffer.from(
      '683D2D0ACB8C9B712A1948B27F741219298D0A450D612C483AF444A4C0FB2B16',
      'hex',
    ),
  },
];

const MAX_LABELS = 16;

type ZoneRecords = {
  keys: DnskeyData[];
  dsRecords: DsData[];
  keyRrsigs: RrsigData[];
};

const pickDnskeys = (answers: Answer[]): DnskeyData[] =>
  answers.flatMap((answer) => (answer.type === 'DNSKEY' ? [answer.data] : []));

const pickDsRecords = (answers: Answer[]): DsData[] =>
  answers.flatMap((answer) => (answer.type === 'DS' ? [answer.data] : []));

// Every name below the root that may be a zone apex, top down. A wildcard
// label is no name of its own.
const listApexCandidates = (name: string): string[] => {
  const labels = name.replace(/^\*\./, '').split('.').filter(Boolean);

  if (labels.length > MAX_LABELS) {
    throw new UserFacingError({
      title: 'Domain name is too deep',
      description: `DNSSEC chain lookups support up to ${MAX_LABELS} labels.`,
    });
  }

  return labels.map((_, index) => labels.slice(-index - 1).join('.'));
};

const fetchRootRecords = async (query: DsChainQuery): Promise<ZoneRecords> => {
  const response = await query('.', 'DNSKEY');
  const keys = pickDnskeys(response.answers);

  if (keys.length === 0) {
    throw new UserFacingError({
      title: 'Root DNSKEY records unavailable',
      description:
        'The root DNSKEY lookup returned no keys. Please try again shortly.',
      retryable: true,
    });
  }

  return {
    keys,
    dsRecords: ROOT_ANCHORS,
    keyRrsigs: response.coveringRrsigs ?? [],
  };
};

// Null when the name is no zone apex: a host, a CNAME or an empty non-terminal
// lives inside the zone above.
const fetchZoneRecords = async (
  name: string,
  query: DsChainQuery,
  isQueriedName: boolean,
): Promise<ZoneRecords | null> => {
  const responses = await Promise.all([
    query(name, 'SOA'),
    query(name, 'DNSKEY'),
    query(name, 'DS'),
  ]);

  if (
    isQueriedName &&
    responses.some((response) => response.rcode === 'NXDOMAIN')
  ) {
    throw new DsChainNameNotFoundError(name);
  }

  const [soa, dnskey, ds] = responses;
  const dsRecords = pickDsRecords(ds.answers);

  // A name is an apex when it has a parent DS, its own SOA, or a parent that
  // delegates it (the walk was referred to its servers). A DNSKEY RRset alone
  // makes no zone cut. The SOA covers parent and child sharing servers, where
  // no referral happens; the referral covers servers hosting no zone at the cut.
  const isApex =
    dsRecords.length > 0 ||
    soa.answers.length > 0 ||
    responses.some((response) => response.zone === name);
  if (!isApex) return null;

  return {
    keys: pickDnskeys(dnskey.answers),
    dsRecords,
    keyRrsigs: dnskey.coveringRrsigs ?? [],
  };
};

const judgeZone = (
  name: string,
  { keys, dsRecords, keyRrsigs }: ZoneRecords,
  chainAbove: DsChainVerdict,
  now?: number,
): DsChainZone => {
  const link = linkKeys(name, dsRecords, keys);

  const zone = {
    name,
    keys,
    dsRecords: dsRecords.map((ds, index) => ({
      ...ds,
      matched: link.matched[index],
    })),
  };

  if (chainAbove !== 'intact') return { ...zone, status: chainAbove };
  if (link.status !== 'linked') return { ...zone, status: link.status };

  // Only DS-linked keys may vouch for the key set: a zone must not
  // authenticate its DNSKEY RRset with a key nothing above it links.
  const keySignature = checkRrsetSignatures({
    type: 'DNSKEY',
    rdatas: keys.map(encodeDnskey),
    rrsigs: keyRrsigs,
    ownerName: name,
    signerName: name,
    trustedKeys: link.linkedKeys,
    now: now ?? Math.floor(Date.now() / 1000),
  });

  return {
    ...zone,
    keySignature,
    status: keySignature.outcome === 'valid' ? 'intact' : 'bad-signature',
  };
};

// `now` (Unix seconds) pins the instant every signature is judged against.
// Without it each is judged when it is checked, so a signature that expires
// while the walk is under way is not reported valid.
export const resolveDsChain = async (
  domain: string,
  query: DsChainQuery,
  now?: number,
): Promise<DsChain> => {
  const name = toCanonicalDnsName(domain) || '.';
  const candidates = listApexCandidates(name);
  const zones = [judgeZone('.', await fetchRootRecords(query), 'intact', now)];

  for (const candidate of candidates) {
    const records = await fetchZoneRecords(
      candidate,
      query,
      candidate === candidates.at(-1),
    );
    if (!records) continue;

    zones.push(judgeZone(candidate, records, zones.at(-1)!.status, now));
  }

  return {
    name,
    zones,
    verdict: zones.at(-1)!.status,
    breakAt: zones.find((zone) => zone.status !== 'intact')?.name,
  };
};

// Rejects with a retryable error at deadlineMs, naming the queries still in
// flight. The abandoned walk runs on until the resolver's own budgets expire;
// thread an AbortSignal through DsChainQuery if that background load shows up.
export const resolveDsChainWithin = async (
  domain: string,
  query: DsChainQuery,
  deadlineMs: number,
): Promise<DsChain> => {
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;

  const trackedQuery: DsChainQuery = async (name, type) => {
    const key = `${name} ${type}`;
    pending.add(key);

    try {
      return await query(name, type);
    } finally {
      pending.delete(key);
    }
  };

  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const cause = new Error(
        `Still waiting after ${deadlineMs}ms for: ${[...pending].join(', ')}`,
      );

      reject(
        new UserFacingError(
          {
            title: 'DNSSEC lookup timed out',
            description:
              'The nameservers along the DNSSEC chain took too long to answer. Please try again shortly.',
            retryable: true,
          },
          { cause },
        ),
      );
    }, deadlineMs);
  });

  try {
    return await Promise.race([resolveDsChain(domain, trackedQuery), deadline]);
  } finally {
    clearTimeout(timer);
  }
};
