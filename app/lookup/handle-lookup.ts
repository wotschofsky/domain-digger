import { domainToASCII, domainToUnicode } from 'node:url';

import { type NextRequest, NextResponse } from 'next/server';

import { isValidDomain } from '@/lib/utils';

const invalidDomainPath = '/lookup/invalid-domain';

function parseLookupDomain(segment: string) {
  let domain: string;
  try {
    domain = decodeURIComponent(segment);
  } catch {
    return null;
  }

  // domainToASCII can truncate at URL delimiters or decode a second time.
  if (domain.length > 253 || /[%/\\?#\s]/.test(domain)) return null;

  const original = domain.toLowerCase();
  const ascii = domainToASCII(original);
  if (!isValidDomain(ascii)) return null;

  // Some Node versions leave invalid Punycode unchanged.
  for (const label of ascii.split('.')) {
    if (!label.startsWith('xn--')) continue;
    const decoded = domainToUnicode(label);
    if (!decoded || decoded === label || domainToASCII(decoded) !== label) {
      return null;
    }
  }

  return { original, ascii };
}

export function handleLookup(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // The rewrite can re-enter the proxy on a different loopback hostname.
  if (pathname === invalidDomainPath) return NextResponse.next();

  const [, , segment, ...tabs] = pathname.split('/');
  const domain = parseLookupDomain(segment);
  if (!domain) {
    return NextResponse.rewrite(new URL(invalidDomainPath, request.url), {
      status: 404,
    });
  }

  if (domain.original === domain.ascii) return NextResponse.next();

  const url = request.nextUrl.clone();
  url.pathname = ['/lookup', domain.ascii, ...tabs].join('/');
  return NextResponse.redirect(url);
}
