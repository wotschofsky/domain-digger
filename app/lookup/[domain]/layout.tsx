import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { type FC, type ReactNode, Suspense, ViewTransition } from 'react';

import { Card } from '@/components/ui/card';

import { ClientOnly } from '@/components/client-only';

import { Footer } from '../../_components/footer';
import { Header } from '../../_components/header';
import { CarbonAdRail } from './_components/carbon-ad';
import { LookupHeader } from './_components/lookup-header';

const StarReminder = dynamic(() =>
  import('./_components/star-reminder').then((m) => ({
    default: m.StarReminder,
  })),
);

type LookupLayoutProps = {
  children: ReactNode;
  params: Promise<{
    domain: string;
  }>;
};

export const generateMetadata = async ({
  params,
}: LookupLayoutProps): Promise<Metadata> => {
  const { domain } = await params;

  return {
    description: `Find DNS records, WHOIS data, SSL/TLS certificate history and other for ${domain} using Domain Digger, the full open-source toolkit for next-level domain analysis.`,
    openGraph: {
      type: 'website',
      description: `Find DNS records, WHOIS data, SSL/TLS certificate history and other for ${domain} using Domain Digger, the full open-source toolkit for next-level domain analysis.`,
    },
  };
};

// The lookup header and tabs read the domain from the URL on the client, so a
// client navigation renders them at once. A full page load renders them with
// the request instead of prerendering skeletons for them.
const LookupLayout: FC<LookupLayoutProps> = ({ children }) => (
  <Suspense>
    <Header showSearch={true} />
    <main className="flex w-full flex-1 flex-col">
      <LookupHeader />

      <div className="flex flex-1 flex-col p-3">
        <Card className="flex-1 py-8">
          <div className="container flex gap-8 px-5 min-[1400px]:max-w-[calc(1400px-2*.75rem)]">
            <ViewTransition
              default="none"
              update={{
                'tab-forward': 'results-forward',
                'tab-back': 'results-back',
                default: 'results-fade',
              }}
            >
              <div className="min-w-0 flex-1">{children}</div>
            </ViewTransition>

            <CarbonAdRail />
          </div>
        </Card>
      </div>
    </main>
    <Footer />

    <ClientOnly>
      <StarReminder />
    </ClientOnly>
  </Suspense>
);

export default LookupLayout;
