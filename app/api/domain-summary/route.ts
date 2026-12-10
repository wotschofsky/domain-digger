import { NextResponse } from 'next/server';

import { useLogger, withEvlog } from '@/lib/evlog';
import {
  type ForSaleSummary,
  getForSaleName,
  lookupForSale,
} from '@/lib/for-sale';
import { formatSalePrice } from '@/lib/format-sale-price';
import {
  type LookupFailure,
  lookupRegistration,
  type Registration,
} from '@/lib/registration';
import { isValidDomain } from '@/lib/utils';

// What the summary tiles show, decided here so the browser only renders it.
export type DomainSummaryTiles =
  | { status: 'unregistered' }
  | {
      // "unknown" when the lookup failed and registration is assumed.
      status: 'registered' | 'unknown';
      registrar: string;
      createdAt: string;
      dnssec: string;
      sale: {
        // The registrable domain the listing sits on, when it isn't the
        // searched name.
        fallbackDomain: string | null;
        // Formatted for display; empty when the listing names no price.
        prices: string[];
        // A website, else an email address.
        link: string | null;
      } | null;
    };

// Tells a lookup worth retrying apart from a TLD nothing can be looked up for.
const FAILURE_LABELS: Record<LookupFailure, string> = {
  'rate-limited': 'Rate limited',
  'no-source': 'No data source',
  failed: 'Unavailable',
};

const toTiles = (
  domain: string,
  registration: Registration,
  sale: ForSaleSummary | null,
): DomainSummaryTiles => {
  if (registration.status === 'unregistered') return { status: 'unregistered' };

  if (registration.status === 'unknown') {
    const reason = FAILURE_LABELS[registration.reason];

    // No sale tile: registration is only assumed.
    return {
      status: 'unknown',
      registrar: reason,
      createdAt: reason,
      dnssec: reason,
      sale: null,
    };
  }

  return {
    status: 'registered',
    // Registries may omit fields (DENIC: no registrar or date).
    registrar: registration.registrar || 'Not listed',
    createdAt: registration.createdAt || 'Not listed',
    dnssec: registration.dnssec || 'Not listed',
    sale: sale?.listing
      ? {
          fallbackDomain:
            sale.domain === getForSaleName(domain) ? null : sale.domain,
          prices: sale.listing.prices.map(formatSalePrice),
          // Links arrive most preferred first (https, http, mailto, tel);
          // a phone number is not linked.
          link:
            sale.listing.links.find((link) => !link.startsWith('tel:')) ?? null,
        }
      : null,
  };
};

export const GET = withEvlog(async (request: Request) => {
  const log = useLogger();
  const domain = new URL(request.url).searchParams.get('domain');

  if (!domain || !isValidDomain(domain)) {
    log.set({ status: 400, reason: 'invalid_domain' });

    return NextResponse.json(
      { error: true, message: 'Invalid domain' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  log.set({ domain });

  const [registration, sale] = await Promise.all([
    lookupRegistration(domain),
    lookupForSale(domain).catch((error: unknown) => {
      log.set({ event: 'sale_lookup_failed' });
      log.error(error instanceof Error ? error : new Error(String(error)));
      return null;
    }),
  ]);

  const tiles = toTiles(domain, registration, sale);
  // The status tells a failed lookup ("Unavailable", "Rate limited") apart
  // from a registry that leaves fields out ("Not listed").
  log.set({ tiles });

  return NextResponse.json(tiles, {
    headers: {
      // Retry a failed lookup soon instead of hiding a listing.
      'Cache-Control':
        sale && registration.status !== 'unknown'
          ? 'public, max-age=600, s-maxage=1800'
          : 'public, max-age=60, s-maxage=60',
    },
  });
});
