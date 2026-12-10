import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { type FC, Fragment } from 'react';

import { getPageMetadata } from '@/lib/page-metadata';
import { lookupRegistrationData } from '@/lib/registration';
import { recordLookupAfter } from '@/lib/search';
import { getBaseDomain } from '@/lib/utils';

import { RdapRecordView } from './_components/rdap-record';

type WhoisResultsPageProps = {
  params: Promise<{
    domain: string;
  }>;
  searchParams: Promise<{
    force?: string;
    source?: string;
  }>;
};

export const generateMetadata = async ({
  params,
  searchParams,
}: WhoisResultsPageProps): Promise<Metadata> => {
  const { domain } = await params;
  const { force, source } = await searchParams;

  const normalizedParams = [
    force !== undefined && 'force',
    source === 'whois' && 'source=whois',
  ].filter(Boolean);

  const suffix = normalizedParams.length
    ? `?${normalizedParams.join('&')}`
    : '';

  return getPageMetadata({
    url: `/lookup/${domain}/whois${suffix}`,
    title: `WHOIS Lookup for ${domain}`,
  });
};

const WhoisResultsPage: FC<WhoisResultsPageProps> = async ({
  params,
  searchParams,
}) => {
  const { domain } = await params;
  const { force, source } = await searchParams;

  const forceOriginal = force !== undefined;
  const forceWhois = source === 'whois';
  const baseDomain = getBaseDomain(domain);
  const lookupTarget = forceOriginal ? domain : baseDomain;

  const result = await lookupRegistrationData(
    lookupTarget,
    forceWhois ? 'whois' : undefined,
  );

  await recordLookupAfter(domain, 'whois', result !== null);

  if (!result) {
    notFound();
  }

  return (
    <>
      {baseDomain !== domain &&
        (force !== undefined ? (
          <>
            <p className="mt-8 text-zinc-500 dark:text-zinc-400">
              Forcing lookup for {domain}
            </p>
            <p className="text-zinc-500 dark:text-zinc-400">
              Lookup{' '}
              <Link
                className="underline decoration-dotted underline-offset-4"
                href={`/lookup/${domain}/whois${forceWhois ? '?source=whois' : ''}`}
              >
                {baseDomain} instead
              </Link>
            </p>
          </>
        ) : (
          <>
            <p className="mt-8 text-zinc-500 dark:text-zinc-400">
              Showing results for {baseDomain}
            </p>
            <p className="text-zinc-500 dark:text-zinc-400">
              Force lookup for{' '}
              <Link
                className="underline decoration-dotted underline-offset-4"
                href={`/lookup/${domain}/whois?force${forceWhois ? '&source=whois' : ''}`}
              >
                {domain} instead
              </Link>
            </p>
          </>
        ))}

      {result.source === 'rdap' ? (
        <RdapRecordView
          server={result.server}
          record={result.record}
          now={new Date()}
        />
      ) : (
        result.responses.map(([key, value]) => (
          <Fragment key={key}>
            <h2 className="mt-14 mb-4 text-xl font-semibold tracking-tight break-all sm:text-2xl">
              {key}
            </h2>
            <code className="break-words">
              {value.split('\n').map((line, index) => (
                <p key={index}>{line}</p>
              ))}
            </code>
          </Fragment>
        ))
      )}
    </>
  );
};

export default WhoisResultsPage;
