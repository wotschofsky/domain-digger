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
      "We couldn't reach the registry's servers for this domain. They may be temporarily unavailable. Please try again shortly.",
    retryable: true,
  },
};

const classifyFailure = (
  rdap: RdapResult['status'],
  hasNoWhoisServer: boolean,
): LookupFailure => {
  if (rdap === 'rate-limited') return 'rate-limited';

  return rdap === 'unsupported' && hasNoWhoisServer ? 'no-source' : 'failed';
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
export type RegistrationData =
  | { source: 'rdap'; server: string; record: RdapRecord }
  | { source: 'whois'; responses: [server: string, raw: string][] };

// Null when there is nothing to show: the registry does not know the name, or
// it has no RDAP server and no WHOIS server sent any text. Unlike
// lookupRegistration, it asks about the name as given, so a caller can force a
// lookup below the registrable domain.
export const lookupRegistrationData = async (
  domain: string,
): Promise<RegistrationData | null> => {
  const rdap = await lookupRdap(domain);
  if (rdap.status === 'not-found') return null;

  if (rdap.status === 'found') {
    return { source: 'rdap', server: rdap.server, record: rdap.record };
  }

  let responses: [server: string, raw: string][];

  try {
    responses = await lookupWhois(domain);
  } catch (error) {
    throw createFailure(rdap.status, error);
  }

  if (responses.length) return { source: 'whois', responses };

  // After a failed RDAP lookup a later try can still find the record.
  if (rdap.status !== 'unsupported') throw createFailure(rdap.status);

  return null;
};
