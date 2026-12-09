import { lookupRdap, type RdapResult } from './rdap';
import { getBaseDomain } from './utils';
import { getWhoisOutcome, type WhoisOutcome } from './whois';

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

const classifyFailure = (
  rdap: RdapResult['status'],
  whois: WhoisOutcome['status'],
): LookupFailure => {
  if (rdap === 'rate-limited') return 'rate-limited';

  return rdap === 'unsupported' && whois === 'unsupported'
    ? 'no-source'
    : 'failed';
};

const toDay = (timestamp: string) => {
  const date = new Date(timestamp);
  if (isNaN(date.getTime())) return null;

  // An RFC 3339 timestamp leads with the registry's own day, which converting
  // to UTC can move by one.
  return (
    /^\d{4}-\d{2}-\d{2}/.exec(timestamp)?.[0] ?? date.toISOString().slice(0, 10)
  );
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
    reason: classifyFailure(rdap.status, whois.status),
  };
};
