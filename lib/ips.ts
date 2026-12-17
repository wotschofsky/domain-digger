import DataLoader from 'dataloader';
import isIP from 'validator/lib/isIP';

import { INCOMPLETE_LOOKUP_ERROR } from './resolvers/base-doh';
import { CloudflareDoHResolver } from './resolvers/cloudflare';
import { UserFacingError } from './user-facing-error';

type IpDetails = {
  country: string;
  countryCode: string;
  region: string;
  regionName: string;
  city: string;
  zip: string;
  lat: number;
  lon: number;
  timezone: string;
  isp: string;
  org: string;
  as: string;
  query: string;
};

type IpApiResponse =
  (IpDetails & { status?: 'success' }) | { status: 'fail'; message?: unknown };

export const getIpDetails = async (ip: string) => {
  if (!isIP(ip))
    throw new UserFacingError({
      title: 'Invalid IP address',
      description: 'The provided IP address is not valid.',
    });

  const url = new URL(`http://ip-api.com/json/${encodeURIComponent(ip)}`);

  let response: Response;

  try {
    response = await fetch(url.toString());
  } catch (error) {
    throw new UserFacingError(
      {
        title: "Couldn't reach ip-api.com",
        description:
          "We couldn't complete the request to ip-api.com. Please try again shortly.",
        retryable: true,
      },
      { cause: error },
    );
  }

  if (!response.ok)
    throw new UserFacingError(
      {
        title: 'ip-api.com is unavailable',
        description:
          'ip-api.com returned an error and may be temporarily down. Please try again shortly.',
        retryable: true,
      },
      {
        cause: new Error(
          `ip-api.com responded with HTTP ${response.status} ${response.statusText}`,
        ),
      },
    );

  const data: IpApiResponse = await response.json();

  // ip-api reports a failed lookup as HTTP 200 with status "fail", which the
  // ok check misses. Unchecked, the all-undefined fields render as a valid but
  // empty result instead of an error.
  if (data.status === 'fail')
    throw new UserFacingError({
      title: "Couldn't look up this IP address",
      description: `ip-api.com could not resolve this address${
        typeof data.message === 'string' ? `: ${data.message}` : '.'
      }`,
    });

  delete data.status;

  return data;
};

export const getIpv4DnsName = (ipv4: string) =>
  ipv4.split('.').reverse().join('.') + '.in-addr.arpa';

export const getIpv6DnsName = (ipv6: string) => {
  let normalizedIpv6 = ipv6.toLowerCase();
  const lastColonIndex = normalizedIpv6.lastIndexOf(':');
  const lastSegment = normalizedIpv6.slice(lastColonIndex + 1);

  if (lastSegment.includes('.')) {
    const octets = lastSegment.split('.').map(Number);

    const embeddedIpv4Segments = [
      ((octets[0] << 8) | octets[1]).toString(16),
      ((octets[2] << 8) | octets[3]).toString(16),
    ];

    normalizedIpv6 =
      normalizedIpv6.slice(0, lastColonIndex + 1) +
      embeddedIpv4Segments.join(':');
  }

  let segments: string[];

  if (normalizedIpv6.includes('::')) {
    const [head, tail] = normalizedIpv6.split('::');
    const headSegments = head ? head.split(':') : [];
    const tailSegments = tail ? tail.split(':') : [];
    const missing = 8 - headSegments.length - tailSegments.length;
    segments = [...headSegments, ...Array(missing).fill('0'), ...tailSegments];
  } else {
    segments = normalizedIpv6.split(':');
  }

  const fullAddress = segments
    .map((segment) => segment.padStart(4, '0'))
    .join('');

  return fullAddress.split('').reverse().join('.') + '.ip6.arpa';
};

export const getIpDnsName = (ip: string) =>
  ip.includes(':') ? getIpv6DnsName(ip) : getIpv4DnsName(ip);

export const lookupReverse = async (ip: string): Promise<string[]> => {
  if (!isIP(ip)) {
    throw new UserFacingError({
      title: 'Invalid IP address',
      description: 'The provided IP address is not valid.',
    });
  }

  try {
    const { records } = await new CloudflareDoHResolver().resolveRecordType(
      getIpDnsName(ip),
      'PTR',
    );

    return records.map((record) => record.data.replace(/\.$/, ''));
  } catch (error) {
    if (error instanceof UserFacingError) {
      // A reverse zone that fails to resolve (often a lame delegation) has
      // no hostnames to show; the IP's other details are still worth it.
      if (error.payload === INCOMPLETE_LOOKUP_ERROR) return [];
      throw error;
    }

    throw new UserFacingError(
      {
        title: "Couldn't reach Cloudflare DNS",
        description:
          "We couldn't complete the request to Cloudflare DNS. Please try again shortly.",
        retryable: true,
      },
      { cause: error },
    );
  }
};

// Rate limits: zeroing the last segment cuts requests; "::" becomes "::0".
// Any final .digits becomes .0 (IPv4-mapped, %eth0.42); %eth0 skips zeroing.
export const normalizeIpEnding = (ip: string) =>
  ip
    .replace(/\.[0-9]+$/, '.0')
    .replace(/:([0-9a-fA-F]+)$/, ':0')
    .replace(/::$/, '::0');

class HostCache extends Map<string, Promise<string[]>> {
  override set(key: string, value: Promise<string[]>) {
    super.set(key, value);
    if (this.size > 1024) this.delete(this.keys().next().value!);

    // A retry may already have replaced an evicted request.
    value.catch(() => {
      if (this.get(key) === value) this.delete(key);
    });
    return this;
  }
}

const lookupHost = async (ip: string) => {
  const { org, isp } = await getIpDetails(normalizeIpEnding(ip));
  return org === isp ? [org] : [org, isp].filter(Boolean);
};

export const hostLookupLoader = new DataLoader<string, string[]>(
  async (keys) =>
    Promise.all(
      keys.map((ip) =>
        lookupHost(ip).catch((error: unknown) =>
          error instanceof Error ? error : new Error(String(error)),
        ),
      ),
    ),
  {
    cacheMap: new HostCache(),
    cacheKeyFn: normalizeIpEnding,
  },
);
