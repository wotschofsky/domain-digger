import { toASCII } from 'punycode';
import isIP from 'validator/lib/isIP';

import { isValidDomain } from './utils';

export const normalizeDomain = (input: string): string => {
  let tDomain;

  try {
    tDomain = new URL(input.trim().toLowerCase()).hostname;
  } catch {
    tDomain = input.trim().toLowerCase();
  }

  const normalizedDomain = tDomain.endsWith('.')
    ? tDomain.slice(0, -1)
    : tDomain;

  return toASCII(normalizedDomain);
};

export type SearchResult =
  | { type: 'empty' }
  | { type: 'ip'; value: string }
  | { type: 'domain'; value: string }
  | { type: 'invalid' };

export const parseSearchInput = (input: string): SearchResult => {
  const trimmedInput = input.trim();

  if (trimmedInput.length === 0) {
    return {
      type: 'empty',
    } as const;
  }

  // Whole input only: the shared IP regexes find IPs inside text, such as a
  // URL's query.
  if (isIP(trimmedInput)) {
    return {
      type: 'ip',
      value: trimmedInput,
    } as const;
  }

  const normalizedDomain = normalizeDomain(trimmedInput);

  // Bare hosts such as 8.8.8.8:443/ don't parse as URLs, so the port and path
  // are still there. IPv6 hosts are wrapped in brackets.
  const hostMatch = normalizedDomain.match(
    /^(?:\[(.+)\]|([\d.]+))(?::\d+)?(?:[/?#].*)?$/,
  );
  const hostIp = hostMatch?.[1] ?? hostMatch?.[2];

  if (hostIp && isIP(hostIp)) {
    return {
      type: 'ip',
      value: hostIp,
    } as const;
  }

  if (isValidDomain(normalizedDomain)) {
    return {
      type: 'domain',
      value: normalizedDomain,
    } as const;
  }

  if (trimmedInput.includes('@')) {
    const result = parseSearchInput(trimmedInput.split('@').pop()!);

    if (result.type === 'empty') {
      return {
        type: 'invalid',
      } as const;
    }

    return result;
  }

  return {
    type: 'invalid',
  } as const;
};
