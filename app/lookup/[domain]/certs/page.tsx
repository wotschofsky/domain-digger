import type { Metadata } from 'next';
import type { FC } from 'react';

import { lookupRelatedCerts } from '@/lib/certs';
import { getPageMetadata } from '@/lib/page-metadata';
import { recordLookupAfter } from '@/lib/search';

import { CertsTable } from './_components/table';

type CertsResultsPageProps = {
  params: Promise<{
    domain: string;
  }>;
};

export const generateMetadata = async ({
  params,
}: CertsResultsPageProps): Promise<Metadata> => {
  const { domain } = await params;

  return getPageMetadata({
    url: `/lookup/${domain}/certs`,
    title: `Certificate Logs for ${domain}`,
  });
};

const CertsResultsPage: FC<CertsResultsPageProps> = async (props) => {
  const { domain } = await props.params;

  const { certs, incomplete } = await lookupRelatedCerts(domain);

  await recordLookupAfter(domain, 'certs', certs.length > 0);

  const resultMessage = (() => {
    if (incomplete)
      return 'Results are incomplete. We couldn’t check wildcard certificates. Please try again shortly.';
    if (!certs.length) return 'No issued certificates found!';
    return `Found ${certs.length} certificates.`;
  })();

  return (
    <>
      {certs.length > 0 && <CertsTable certs={certs} />}

      <p className="mt-8 text-center text-zinc-500 dark:text-zinc-400">
        {resultMessage}
      </p>
    </>
  );
};

export default CertsResultsPage;
