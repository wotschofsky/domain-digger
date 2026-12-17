export const LOOKUP_FEATURES = [
  {
    id: 'dns',
    label: 'DNS',
    segment: '(dns)',
    path: '',
    landingPath: '/',
    includeResultsInSitemap: true,
    footerLabel: 'DNS Lookup',
    lookupType: 'dns',
  },
  {
    id: 'map',
    label: 'DNS Map',
    segment: 'map',
    path: '/map',
    landingPath: '/map',
    includeResultsInSitemap: false,
    footerLabel: 'Global DNS Lookup',
    lookupType: 'dns',
  },
  {
    id: 'dnssec',
    label: 'DNSSEC',
    segment: 'dnssec',
    path: '/dnssec',
    landingPath: '/dnssec',
    includeResultsInSitemap: true,
    footerLabel: 'DNSSEC Lookup',
    lookupType: 'dnssec',
  },
  {
    id: 'whois',
    label: 'Whois',
    segment: 'whois',
    path: '/whois',
    landingPath: '/whois',
    includeResultsInSitemap: true,
    footerLabel: 'WHOIS Lookup',
    lookupType: 'whois',
  },
  {
    id: 'certs',
    label: 'Certs',
    segment: 'certs',
    path: '/certs',
    landingPath: '/certs',
    includeResultsInSitemap: true,
    footerLabel: 'Certificate Logs',
    lookupType: 'certs',
  },
  {
    id: 'subdomains',
    label: 'Subdomains',
    segment: 'subdomains',
    path: '/subdomains',
    landingPath: '/subdomains',
    includeResultsInSitemap: false,
    footerLabel: 'Subdomains Finder',
    lookupType: 'subdomains',
  },
] as const;

export type LookupType = (typeof LOOKUP_FEATURES)[number]['lookupType'];

// The DNS tab's resolver selection, kept when a link switches to another domain
const RESOLVER_PARAMS = ['resolver', 'location'] as const;

export const keepResolverParams = (path: string, currentSearch: string) => {
  const current = new URLSearchParams(currentSearch);
  const kept = new URLSearchParams();

  for (const key of RESOLVER_PARAMS) {
    const value = current.get(key);
    if (value) kept.set(key, value);
  }

  // Not kept.size: browsers Next.js still targets (Safari 16.4) lack it
  const query = kept.toString();
  return query ? `${path}?${query}` : path;
};
