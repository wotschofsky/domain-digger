import { log } from 'evlog';
import { type firstResult, whoisDomain } from 'whoiser';

import { lookupRdap, type RdapResult } from './rdap';
import { UserFacingError } from './user-facing-error';
import { getBaseDomain, serializeError } from './utils';

type WhoisResponse = {
  server: string;
  data: ReturnType<typeof firstResult>;
  raw: string;
};

// The one way whoiser is called. whoiser resolves socket errors and timeouts
// as { error } per server, so a lookup no server answered rejects as well.
const queryWhois = async (domain: string): Promise<WhoisResponse[]> => {
  const results = Object.entries(
    await whoisDomain(domain, { raw: true, timeout: 5000 }),
  );
  const answered = results.filter(([, data]) => !('error' in data));
  if (!answered.length) {
    throw new Error(
      `No WHOIS server answered for ${domain}: ${results.map(([server, data]) => `${server}: ${data.error}`).join('; ')}`,
    );
  }

  return answered.map(([server, data]) => {
    const raw = data.__raw;
    return {
      server,
      data,
      raw: raw ? (Array.isArray(raw) ? raw.join('\n') : raw) : '',
    };
  });
};

export const lookupWhois = async (
  domain: string,
): Promise<[server: string, raw: string][]> => {
  let responses: WhoisResponse[];
  try {
    responses = await queryWhois(domain);
  } catch (error) {
    throw new UserFacingError(
      {
        title: 'WHOIS lookup failed',
        description:
          "We couldn't reach the WHOIS server for this domain. It may be temporarily unavailable or rate limiting our requests. Please try again shortly.",
        retryable: true,
      },
      { cause: error },
    );
  }

  return responses
    .filter(({ raw }) => raw)
    .map(({ server, raw }) => [server, raw]);
};

const UNREGISTERED_INDICATORS = [
  'domain not found',
  'no information available',
  'no se encuentra registrado', // ar
  'object_not_found', // mx
  'is free', // .nl
  'no data was found', // co.il
  'no entries found', // cz
  'no data found',
  'no information was found',
  'no match',
  'no object found',
  'not been registered',
  'does not exist', // top
  'not found',
  'status: free',
  'status: available', // eu
  'unassignable', // postiglione.sa.it
];

// Why neither RDAP nor WHOIS answered.
export type LookupFailure =
  // The registry refuses our requests for now; a later try can work.
  | 'rate-limited'
  // No RDAP or WHOIS server is known for the TLD; trying again cannot work.
  | 'no-source'
  // A server could not be reached or answered with an error.
  | 'failed';

export type WhoisOutcome =
  | {
      status: 'registered';
      registrar: string | null;
      createdAt: string | null;
      dnssec: string | null;
    }
  | { status: 'unregistered' }
  // The lookup failed, so registration is neither confirmed nor ruled out.
  | { status: 'unknown'; reason: LookupFailure };

// whoiser reports a TLD without a WHOIS server only through its message.
const hasNoWhoisServer = (error: unknown) =>
  error instanceof Error &&
  /^TLD (for )?".+" not (supported|found)$/.test(error.message);

const classifyFailure = (
  rdap: RdapResult['status'],
  whoisError: unknown,
): LookupFailure => {
  if (rdap === 'rate-limited') return 'rate-limited';

  return rdap === 'unsupported' && hasNoWhoisServer(whoisError)
    ? 'no-source'
    : 'failed';
};

const toIsoDate = (value: string) => {
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

export const getWhoisOutcome = async (
  domain: string,
): Promise<WhoisOutcome> => {
  const baseDomain = getBaseDomain(domain);

  // A 404 is the registry's answer; only a lookup without one moves to WHOIS.
  const rdap = await lookupRdap(baseDomain);
  if (rdap.status === 'not-found') return { status: 'unregistered' };

  if (rdap.status === 'found') {
    return {
      status: 'registered',
      registrar: rdap.record.registrar || null,
      createdAt: toIsoDate(rdap.record.registeredAt),
      dnssec: rdap.record.delegation,
    };
  }

  let response: WhoisResponse;
  try {
    [response] = await queryWhois(baseDomain);
  } catch (error) {
    // Swallowed into the tiles' text, so nothing else logs it.
    log.warn({
      message: 'whois_summary_failed',
      domain: baseDomain,
      error: serializeError(error),
    });

    return { status: 'unknown', reason: classifyFailure(rdap.status, error) };
  }

  const { data, raw } = response;
  if (
    UNREGISTERED_INDICATORS.some((indicator) =>
      raw.toLowerCase().includes(indicator),
    )
  ) {
    return { status: 'unregistered' };
  }

  return {
    status: 'registered',
    registrar: data['Registrar']?.toString() || null,
    createdAt: toIsoDate(String(data['Created Date'])),
    dnssec: data['DNSSEC']?.toString() || null,
  };
};
