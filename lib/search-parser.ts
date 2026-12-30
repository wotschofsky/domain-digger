import { toASCII } from 'punycode';
import isIP from 'validator/lib/isIP';

import { isValidDomain } from './utils';

export const normalizeDomain = (input: string): string => {
  // Without a scheme, example.com:443 parses as a URL with the scheme
  // "example.com:", so drop the port and path first.
  const trimmedInput = input
    .trim()
    .toLowerCase()
    .replace(
      /^([^:/?#]+|\[[^\]]+\])(?::(\d+))?(?:[/?#].*)?$/,
      (match, host, port = '0') => (Number(port) <= 65535 ? host : match),
    );

  let tDomain;

  try {
    tDomain = new URL(trimmedInput).hostname;
  } catch {
    tDomain = trimmedInput;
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

  // URL hosts wrap IPv6 addresses in brackets.
  const hostIp = normalizedDomain.replace(/^\[([^:]*:.*)\]$/, '$1');

  if (isIP(hostIp)) {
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
