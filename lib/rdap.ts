import { log } from 'evlog';

import { serializeError } from './utils';

// Only the members the app reads; the parsed response keeps everything else.
export type RdapEntity = {
  roles?: string[];
  publicIds?: { type: string; identifier: string }[];
  vcardArray?: [
    'vcard',
    [
      name: string,
      params: Record<string, unknown>,
      type: string,
      value: unknown,
    ][],
  ];
  // Contacts of the entity, such as a registrar's abuse desk.
  entities?: RdapEntity[];
};

export type RdapDomain = {
  objectClassName: 'domain';
  ldhName?: string;
  handle?: string;
  status?: string[];
  events?: { eventAction: string; eventDate: string }[];
  entities?: RdapEntity[];
  nameservers?: { ldhName?: string }[];
  secureDNS?: {
    delegationSigned?: boolean;
    dsData?: {
      keyTag: number;
      algorithm: number;
      digestType: number;
      digest: string;
    }[];
  };
};

export type RdapResult =
  | { status: 'found'; server: string; domain: RdapDomain }
  | { status: 'not-found'; server: string }
  // No RDAP server is known for the TLD.
  | { status: 'unsupported' };

type Bootstrap = {
  services: [tlds: string[], baseUrls: string[]][];
};

const TIMEOUT = 2500;

// RDAP servers that IANA's bootstrap file omits. A bootstrap entry wins.
// Each answered 200 for a registered name and 404 for one that cannot exist
// on 2026-12-08.
const UNLISTED_SERVERS: Record<string, string> = {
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

const getRdapServer = async (tld: string): Promise<string | null> => {
  const listed = await getListedServer(tld).catch((error: unknown) => {
    // Every listed TLD silently moves to WHOIS, so nothing else shows it.
    log.warn({
      message: 'rdap_bootstrap_failed',
      error: serializeError(error),
    });
    return undefined;
  });

  return listed ?? UNLISTED_SERVERS[tld] ?? null;
};

// The registry asks us to slow down (RFC 7480 §5.5).
export class RdapRateLimitError extends Error {}

const isRdapDomain = (body: unknown): body is RdapDomain =>
  typeof body === 'object' &&
  body !== null &&
  'objectClassName' in body &&
  body.objectClassName === 'domain';

// Rejects on a timeout, a network error, a status other than 200 or 404, or
// a 200 body that is not a domain object.
export const lookupRdap = async (domain: string): Promise<RdapResult> => {
  const server = await getRdapServer(domain.split('.').at(-1)!);
  if (!server) return { status: 'unsupported' };

  const url = `${server}domain/${domain}`;
  const response = await fetch(url, {
    headers: { Accept: 'application/rdap+json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT),
  });
  // The body is optional and often empty (RFC 7480 §5.3).
  if (response.status === 404) return { status: 'not-found', server };
  if (response.status !== 200) {
    const message = `Bad response from RDAP server: HTTP ${response.status} from ${url}`;
    throw response.status === 429
      ? new RdapRateLimitError(message)
      : new Error(message);
  }

  const body: unknown = await response.json();
  if (!isRdapDomain(body)) {
    throw new Error(`No domain object in the RDAP response from ${url}`);
  }
  return { status: 'found', server, domain: body };
};
