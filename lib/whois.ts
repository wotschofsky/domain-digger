import { log } from 'evlog';
import { type firstResult, whoisDomain } from 'whoiser';

import { lookupRdap, type RdapDomain, type RdapResult } from './rdap';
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

// RDAP is asked first. Null sends the lookup on to WHOIS: no RDAP server is
// known for the TLD, or the one asked did not give a usable answer.
const queryRdap = async (
  domain: string,
): Promise<Exclude<RdapResult, { status: 'unsupported' }> | null> => {
  try {
    const result = await lookupRdap(domain);
    return result.status === 'unsupported' ? null : result;
  } catch (error) {
    log.warn({
      message: 'rdap_failed',
      domain,
      error: serializeError(error),
    });
    return null;
  }
};

export const lookupWhois = async (
  domain: string,
): Promise<[server: string, raw: string][]> => {
  const rdap = await queryRdap(domain);
  if (rdap?.status === 'not-found') return [];
  if (rdap) {
    return [
      [new URL(rdap.server).hostname, JSON.stringify(rdap.domain, null, 2)],
    ];
  }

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

export type WhoisOutcome =
  | {
      status: 'registered';
      registrar: string | null;
      createdAt: string | null;
      dnssec: string | null;
    }
  | { status: 'unregistered' }
  // The lookup failed, so registration is neither confirmed nor ruled out.
  | { status: 'unknown' };

const toIsoDate = (value: string) => {
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

const summarizeRdap = (
  domain: RdapDomain,
): Extract<WhoisOutcome, { status: 'registered' }> => {
  const registrar = domain.entities
    ?.find(({ roles }) => roles?.includes('registrar'))
    ?.vcardArray?.[1].find(([name]) => name === 'fn')?.[3];
  const registration = domain.events?.find(
    ({ eventAction }) => eventAction === 'registration',
  );
  const signed = domain.secureDNS?.delegationSigned;

  return {
    status: 'registered',
    registrar: typeof registrar === 'string' ? registrar : null,
    createdAt: registration ? toIsoDate(registration.eventDate) : null,
    // The wording gTLD WHOIS answers use.
    dnssec:
      signed === true
        ? 'signedDelegation'
        : signed === false
          ? 'unsigned'
          : null,
  };
};

export const getWhoisOutcome = async (
  domain: string,
): Promise<WhoisOutcome> => {
  const baseDomain = getBaseDomain(domain);

  const rdap = await queryRdap(baseDomain);
  if (rdap?.status === 'not-found') return { status: 'unregistered' };
  if (rdap) return summarizeRdap(rdap.domain);

  let response: WhoisResponse;
  try {
    [response] = await queryWhois(baseDomain);
  } catch (error) {
    // Swallowed into "Unavailable" tiles, so nothing else logs it.
    log.warn({
      message: 'whois_summary_failed',
      domain: baseDomain,
      error: serializeError(error),
    });
    return { status: 'unknown' };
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
