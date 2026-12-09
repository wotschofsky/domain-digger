import { log } from 'evlog';
import { type firstResult, whoisDomain } from 'whoiser';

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

export type WhoisOutcome =
  | {
      status: 'registered';
      registrar: string | null;
      createdAt: string | null;
      dnssec: string | null;
    }
  | { status: 'unregistered' }
  // IANA lists no WHOIS server for the TLD, so there is none to ask.
  | { status: 'unsupported' }
  // The lookup failed, so registration is neither confirmed nor ruled out.
  | { status: 'unknown' };

// whoiser reports a TLD without a WHOIS server only through its message. Its
// 'TLD "x" not found' also covers an empty reply from IANA, so it is not one.
const hasNoWhoisServer = (error: unknown) =>
  error instanceof Error && /^TLD for ".+" not supported$/.test(error.message);

export const getWhoisOutcome = async (
  domain: string,
): Promise<WhoisOutcome> => {
  const baseDomain = getBaseDomain(domain);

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

    return { status: hasNoWhoisServer(error) ? 'unsupported' : 'unknown' };
  }

  const { data, raw } = response;
  if (
    UNREGISTERED_INDICATORS.some((indicator) =>
      raw.toLowerCase().includes(indicator),
    )
  ) {
    return { status: 'unregistered' };
  }

  const createdAt = new Date(String(data['Created Date']));
  return {
    status: 'registered',
    registrar: data['Registrar']?.toString() || null,
    createdAt: isNaN(createdAt.getTime())
      ? null
      : createdAt.toISOString().slice(0, 10),
    dnssec: data['DNSSEC']?.toString() || null,
  };
};
