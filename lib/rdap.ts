import { log } from 'evlog';

import { isRdapDomain, RdapRecord } from './rdap-record';
import { serializeError } from './utils';

export type RdapResult =
  // server is the hostname asked; a redirect can make another one answer.
  | { status: 'found'; server: string; record: RdapRecord }
  // The registry does not know the name.
  | { status: 'not-found' }
  // No RDAP server is known for the TLD.
  | { status: 'unsupported' }
  // The registry asks us to slow down (RFC 7480 §5.5).
  | { status: 'rate-limited' }
  | { status: 'failed' };

type Bootstrap = {
  services: [tlds: string[], baseUrls: string[]][];
};

const TIMEOUT = 2500;

// Missing from IANA's bootstrap file, whose entry wins once it lists the TLD.
// Each answered 200 for a registered name and 404 for an impossible one on
// 2026-12-08.
const UNLISTED_SERVERS: Partial<Record<string, string>> = {
  de: 'https://rdap.denic.de/',
  ch: 'https://rdap.nic.ch/',
  li: 'https://rdap.nic.li/',
  co: 'https://rdap.registry.co/co/',
  us: 'https://rdap.nic.us/',
  so: 'https://rdap.nic.so/',
  ws: 'https://rdap.website.ws/',
  io: 'https://rdap.identitydigital.services/rdap/',
  me: 'https://rdap.identitydigital.services/rdap/',
  sh: 'https://rdap.identitydigital.services/rdap/',
};

// Base URLs end in "/" (RFC 9224 §3), and a service's URLs are equivalent.
const getListedServer = async (tld: string): Promise<string | undefined> => {
  const response = await fetch('https://data.iana.org/rdap/dns.json', {
    next: { revalidate: 24 * 60 * 60 },
    signal: AbortSignal.timeout(TIMEOUT),
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch RDAP bootstrap: HTTP ${response.status}`);
  }

  const { services } = (await response.json()) as Bootstrap;
  return services.find(([tlds]) => tlds.includes(tld))?.[1][0];
};

// Undefined when the bootstrap file could not be read and no unlisted server
// is known: whether the TLD has a server is then unknown, and a later try can
// find one.
const getRdapServer = async (
  tld: string,
): Promise<string | null | undefined> => {
  try {
    return (await getListedServer(tld)) || UNLISTED_SERVERS[tld] || null;
  } catch (error) {
    log.warn({
      message: 'rdap_bootstrap_failed',
      error: serializeError(error),
    });

    return UNLISTED_SERVERS[tld];
  }
};

// Never rejects: a failed lookup is logged here, the only place that sees
// its cause, and reported as a status.
export const lookupRdap = async (domain: string): Promise<RdapResult> => {
  const server = await getRdapServer(domain.split('.').at(-1)!.toLowerCase());
  if (server === null) return { status: 'unsupported' };
  if (server === undefined) return { status: 'failed' };

  const url = `${server}domain/${domain}`;
  let response: Response | undefined;

  try {
    response = await fetch(url, {
      headers: { Accept: 'application/rdap+json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT),
    });

    // The body is optional and often empty (RFC 7480 §5.3).
    if (response.status === 404) return { status: 'not-found' };
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);

    const body: unknown = await response.json();
    if (!isRdapDomain(body)) throw new Error('No domain object in the body');

    return {
      status: 'found',
      server: new URL(server).hostname,
      record: new RdapRecord(body),
    };
  } catch (error) {
    log.warn({ message: 'rdap_failed', url, error: serializeError(error) });

    return { status: response?.status === 429 ? 'rate-limited' : 'failed' };
  }
};
