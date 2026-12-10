import { lookupRdap, type RdapResult } from './rdap';
import { type RdapRecord, toDay } from './rdap-record';
import {
  UserFacingError,
  type UserFacingErrorPayload,
} from './user-facing-error';
import { getBaseDomain } from './utils';
import { getWhoisOutcome, hasNoWhoisServer, lookupWhois } from './whois';

// Why neither RDAP nor WHOIS answered.
export type LookupFailure =
  // The registry refuses our requests for now; a later try can work.
  | 'rate-limited'
  // No RDAP or WHOIS server is known for the TLD; trying again cannot work.
  | 'no-source'
  // A server could not be reached or answered with an error.
  | 'failed';

export type Registration =
  | {
      status: 'registered';
      registrar: string | null;
      createdAt: string | null;
      dnssec: string | null;
    }
  | { status: 'unregistered' }
  // Neither source answered, so registration is neither confirmed nor ruled out.
  | { status: 'unknown'; reason: LookupFailure };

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
      "The registry's servers gave us no usable answer for this domain. They may be temporarily unavailable. Please try again shortly.",
    retryable: true,
  },
};

const classifyFailure = (
  rdap: RdapResult['status'],
  noWhoisServer: boolean,
): LookupFailure => {
  if (rdap === 'rate-limited') return 'rate-limited';

  return rdap === 'unsupported' && noWhoisServer ? 'no-source' : 'failed';
};

export const lookupRegistration = async (
  domain: string,
): Promise<Registration> => {
  // A 404 is the registry's answer; only a lookup without one moves to WHOIS.
  const rdap = await lookupRdap(getBaseDomain(domain));
  if (rdap.status === 'not-found') return { status: 'unregistered' };

  if (rdap.status === 'found') {
    return {
      status: 'registered',
      registrar: rdap.record.registrar || null,
      createdAt: toDay(rdap.record.registeredAt),
      dnssec: rdap.record.delegation,
    };
  }

  const whois = await getWhoisOutcome(domain);
  if (whois.status === 'registered' || whois.status === 'unregistered') {
    return whois;
  }

  return {
    status: 'unknown',
    reason: classifyFailure(rdap.status, whois.status === 'unsupported'),
  };
};

const createFailure = (rdap: RdapResult['status'], cause?: unknown) =>
  new UserFacingError(
    FAILURE_MESSAGES[classifyFailure(rdap, hasNoWhoisServer(cause))],
    { cause },
  );

// What a registry published about a domain, as RDAP's record or as the text
// each WHOIS server sent.
type RegistrationData =
  | { source: 'rdap'; server: string; record: RdapRecord }
  | { source: 'whois'; responses: [server: string, raw: string][] };

const NO_WHOIS_SERVER: UserFacingErrorPayload = {
  title: 'No WHOIS server for this TLD',
  description:
    'IANA lists no WHOIS server for this TLD, so there is no WHOIS text to show. Set the source back to Auto to check whether the registry publishes the data over RDAP.',
  retryable: false,
};

const lookupWhoisData = async (
  domain: string,
): Promise<RegistrationData | null> => {
  let responses: [server: string, raw: string][];

  try {
    responses = await lookupWhois(domain);
  } catch (error) {
    throw new UserFacingError(
      hasNoWhoisServer(error) ? NO_WHOIS_SERVER : FAILURE_MESSAGES.failed,
      { cause: error },
    );
  }

  return responses.length ? { source: 'whois', responses } : null;
};

// Null when there is nothing to show: RDAP does not know the name, or RDAP has
// no server or was not asked (source 'whois') and no WHOIS server sent any
// text. Asks about the whole name, so a caller can force a lookup below the
// registrable domain.
export const lookupRegistrationData = async (
  domain: string,
  source?: 'whois',
): Promise<RegistrationData | null> => {
  // Both lookups find their server by the last label, which a root dot empties.
  const name = domain.replace(/\.$/, '');

  if (source === 'whois') return lookupWhoisData(name);

  const rdap = await lookupRdap(name);
  if (rdap.status === 'not-found') return null;

  if (rdap.status === 'found') {
    return { source: 'rdap', server: rdap.server, record: rdap.record };
  }

  let responses: [server: string, raw: string][];

  try {
    responses = await lookupWhois(name);
  } catch (error) {
    throw createFailure(rdap.status, error);
  }

  if (responses.length) return { source: 'whois', responses };

  // After a failed RDAP lookup a later try can still find the record.
  if (rdap.status !== 'unsupported') throw createFailure(rdap.status);

  return null;
};
