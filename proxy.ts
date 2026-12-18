import { evlogMiddleware } from 'evlog/next';
import { type NextRequest, NextResponse } from 'next/server';

import { handleLookup } from './app/lookup/handle-lookup';
import { parseSearchInput } from './lib/search-parser';

const addEvlogHeaders = evlogMiddleware();

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Validate before streaming commits a 200 response.
  if (pathname.startsWith('/lookup/')) return handleLookup(request);
  if (pathname !== '/') return addEvlogHeaders(request);

  const url = request.nextUrl.clone();
  const parsed = parseSearchInput(url.searchParams.get('q')!);
  url.searchParams.delete('q');

  // IP addresses can only be handled by the search form.
  if (parsed.type === 'domain') url.pathname = `/lookup/${parsed.value}`;
  return NextResponse.redirect(url);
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
