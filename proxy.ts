import { domainToASCII, domainToUnicode } from 'node:url';

import { evlogMiddleware } from 'evlog/next';
import { type NextRequest, NextResponse } from 'next/server';

import { parseSearchInput } from './lib/search-parser';
import { isValidDomain } from './lib/utils';

const addEvlogHeaders = evlogMiddleware();

const lookupDomain = (segment: string) => {
  try {
    const domain = decodeURIComponent(segment);
    // domainToASCII can truncate at URL delimiters or decode a second time.
    if (domain.length > 253 || /[%/\\?#\s]/.test(domain)) return null;
    return domain.toLowerCase();
  } catch {
    return null;
  }
};

// Some Node versions leave invalid Punycode unchanged instead of rejecting it.
const hasInvalidPunycode = (domain: string) =>
  domain.split('.').some((label) => {
    if (!label.startsWith('xn--')) return false;
    const decoded = domainToUnicode(label);
    return !decoded || decoded === label || domainToASCII(decoded) !== label;
  });

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // A rewrite through a different loopback hostname can re-enter the proxy.
  if (pathname === '/lookup/invalid-domain') return NextResponse.next();

  if (pathname.startsWith('/lookup/')) {
    const [, , segment, ...tabs] = pathname.split('/');
    const domain = lookupDomain(segment);
    const ascii = domain && domainToASCII(domain);

    // Reject before the lookup starts and streaming commits a 200.
    if (!ascii || !isValidDomain(ascii) || hasInvalidPunycode(ascii)) {
      return NextResponse.rewrite(
        new URL('/lookup/invalid-domain', request.url),
        {
          status: 404,
        },
      );
    }

    if (domain !== ascii) {
      const url = request.nextUrl.clone();
      url.pathname = ['/lookup', ascii, ...tabs].join('/');
      return NextResponse.redirect(url);
    }

    return NextResponse.next();
  }

  if (pathname !== '/') {
    return addEvlogHeaders(request);
  }

  const url = request.nextUrl.clone();
  const searchTerm = url.searchParams.get('q')!;
  const parsed = parseSearchInput(searchTerm);

  switch (parsed.type) {
    case 'domain':
      url.pathname = `/lookup/${parsed.value}`;
      url.searchParams.delete('q');
      return NextResponse.redirect(url);
    // IP addresses can only be handled by the search form
    case 'ip':
    case 'invalid':
    case 'empty':
    default:
      url.searchParams.delete('q');
      return NextResponse.redirect(url);
  }
}

export const config = {
  matcher: [
    '/api/:path*',
    '/lookup/:domain/:path*',
    {
      source: '/',
      has: [{ type: 'query', key: 'q' }],
    },
  ],
};
