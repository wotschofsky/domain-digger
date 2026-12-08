import { log } from 'evlog';
import { type firstResult, whoisDomain } from 'whoiser';

import {
  lookupRdap,
  type RdapDomain,
  RdapRateLimitError,
  type RdapResult,
} from './rdap';
import {
  delegationState,
  entityName,
  type RdapRecord,
  readRdapDomain,
} from './rdap-record';
import {
  UserFacingError,
  type UserFacingErrorPayload,
} from './user-facing-error';
import { getBaseDomain, serializeError } from './utils';

type WhoisResponse = {
  server: string;
  data: ReturnType<typeof firstResult>;
  raw: string;
};

// IANA lists no WHOIS server for the TLD, so there is none to ask.
class NoWhoisServerError extends Error {}

// The one way whoiser is called. whoiser resolves socket errors and timeouts
// as { error } per server, so a lookup no server answered rejects as well.
const queryWhois = async (domain: string): Promise<WhoisResponse[]> => {
  const lookup = await whoisDomain(domain, { raw: true, timeout: 5000 }).catch(
    (error: unknown) => {
      // whoiser only tells this apart from a failed lookup by its message.
      if (
        error instanceof Error &&
        /not (supported|found)$/.test(error.message)
      )
        throw new NoWhoisServerError(error.message);
      throw error;
    },
  );
  const results = Object.entries(lookup);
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

type RdapAttempt = RdapResult | { status: 'rate-limited' | 'failed' };

// RDAP is asked first. Anything but an answer about the name sends the
// lookup on to WHOIS.
const queryRdap = async (domain: string): Promise<RdapAttempt> => {
  try {
    return await lookupRdap(domain);
  } catch (error) {
    log.warn({
      message: 'rdap_failed',
      domain,
      error: serializeError(error),
    });
    return {
      status: error instanceof RdapRateLimitError ? 'rate-limited' : 'failed',
    };
  }
};

// Why neither RDAP nor WHOIS answered.
export type LookupFailure =
  // The registry refuses our requests for now; a later try can work.
  | 'rate-limited'
  // No RDAP or WHOIS server is known for the TLD; trying again cannot work.
  | 'no-source'
  // A server could not be reached or answered with an error.
  | 'failed';

const classifyFailure = (
  rdap: RdapAttempt,
  whoisError: unknown,
): LookupFailure => {
  if (rdap.status === 'rate-limited') return 'rate-limited';
  return rdap.status === 'unsupported' &&
    whoisError instanceof NoWhoisServerError
    ? 'no-source'
    : 'failed';
};

const FAILURE_MESSAGES: Record<LookupFailure, UserFacingErrorPayload> = {
  'rate-limited': {
    title: 'The registry is rate limiting us',
    description:
      "The registry's server is turning our requests away for now because it has received too many. This is temporary, so please try again in a few minutes.",
    retryable: true,
  },
  'no-source': {
    title: 'No registration data for this TLD',
    description:
      "We don't know of an RDAP or WHOIS server for this TLD, so there is nothing we can look up. Trying again won't change that.",
    retryable: false,
  },
  failed: {
    title: 'WHOIS lookup failed',
    description:
      "We couldn't reach the registry's servers for this domain. They may be temporarily unavailable. Please try again shortly.",
    retryable: true,
  },
};

export type WhoisLookup =
  | {
      source: 'rdap';
      server: string;
      record: RdapRecord;
      // The registry's answer as indented JSON.
      raw: string;
    }
  | { source: 'whois'; responses: [server: string, raw: string][] };

// Null when there is nothing to show: the registry does not know the name,
// or no WHOIS server sent any text.
export const lookupWhois = async (
  domain: string,
): Promise<WhoisLookup | null> => {
  const rdap = await queryRdap(domain);
  if (rdap.status === 'not-found') return null;
  if (rdap.status === 'found') {
    return {
      source: 'rdap',
      server: new URL(rdap.server).hostname,
      record: readRdapDomain(rdap.domain),
      raw: JSON.stringify(rdap.domain, null, 2),
    };
  }

  let responses: WhoisResponse[];
  try {
    responses = await queryWhois(domain);
  } catch (error) {
    throw new UserFacingError(FAILURE_MESSAGES[classifyFailure(rdap, error)], {
      cause: error,
    });
  }

  const answered = responses.filter(({ raw }) => raw);
  if (!answered.length) return null;

  return {
    source: 'whois',
    responses: answered.map(({ server, raw }) => [server, raw]),
  };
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

const toIsoDate = (value: string) => {
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

const summarizeRdap = (
  domain: RdapDomain,
): Extract<WhoisOutcome, { status: 'registered' }> => {
  const registrar = domain.entities?.find(({ roles }) =>
    roles?.includes('registrar'),
  );
  const registration = domain.events?.find(
    ({ eventAction }) => eventAction === 'registration',
  );

  return {
    status: 'registered',
    registrar: (registrar && entityName(registrar)) || null,
    createdAt: registration ? toIsoDate(registration.eventDate) : null,
    dnssec: delegationState(domain),
  };
};

export const getWhoisOutcome = async (
  domain: string,
): Promise<WhoisOutcome> => {
  const baseDomain = getBaseDomain(domain);

  const rdap = await queryRdap(baseDomain);
  if (rdap.status === 'not-found') return { status: 'unregistered' };
  if (rdap.status === 'found') return summarizeRdap(rdap.domain);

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
    return { status: 'unknown', reason: classifyFailure(rdap, error) };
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
