import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { RdapRecordView } from './rdap-record';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));

const rows = (markup: string) => {
  const container = document.createElement('div');
  container.innerHTML = markup;
  return [...container.querySelectorAll('dl > div')].map((row) => [
    row.querySelector('dt')!.textContent,
    row.querySelector('dd')!.textContent,
  ]);
};

describe('RdapRecordView', () => {
  it('lists the record with dates and statuses explained', () => {
    const markup = renderToStaticMarkup(
      <RdapRecordView
        server="rdap.verisign.com"
        raw="{}"
        now={new Date('2026-12-08T16:00:00Z')}
        record={{
          name: 'CLOUDFLARE.NET',
          registryId: '1542998918_DOMAIN_NET-VRSN',
          events: [
            { label: 'Registered', date: '2009-02-17T22:08:05Z' },
            { label: 'Expires', date: 'unknown' },
          ],
          contacts: [
            {
              role: 'Registrar',
              name: 'Cloudflare, Inc.',
              organization: '',
              ianaId: '1910',
              address: '',
              phone: '',
              email: '',
            },
            {
              role: 'Registrar abuse contact',
              name: '',
              organization: '',
              ianaId: '',
              address: '',
              phone: '+1.6503198930',
              email: 'registrar-abuse@cloudflare.com',
            },
          ],
          statuses: [
            {
              name: 'client delete prohibited',
              description: 'The registrar blocks deletion of the domain.',
            },
            { name: 'connect', description: null },
          ],
          nameservers: ['NS1.CLOUDFLARE.NET.'],
          delegation: 'signedDelegation',
          dsRecords: [
            { keyTag: 2371, algorithm: 13, digestType: 2, digest: '90F710A1' },
          ],
        }}
      />,
    );
    expect(rows(markup)).toEqual([
      ['Domain', 'CLOUDFLARE.NETRegistry ID 1542998918_DOMAIN_NET-VRSN'],
      ['Registered', '2009-02-1717 years ago'],
      ['Expires', 'unknown'],
      ['Registrar', 'Cloudflare, Inc.IANA ID 1910'],
      [
        'Registrar abuse contact',
        '+1.6503198930registrar-abuse@cloudflare.com',
      ],
      [
        'Status',
        'client delete prohibitedThe registrar blocks deletion of the domain.connect',
      ],
      ['Name servers', 'NS1.CLOUDFLARE.NET'],
      ['DNSSEC', 'SignedDS key tag 2371 · ECDSAP256SHA256 · SHA-256'],
    ]);
  });

  it('leaves out rows the registry gave nothing for', () => {
    const markup = renderToStaticMarkup(
      <RdapRecordView
        server="rdap.denic.de"
        raw="{}"
        now={new Date('2026-12-08T16:00:00Z')}
        record={{
          name: 'example.de',
          registryId: '',
          events: [],
          contacts: [],
          statuses: [],
          nameservers: [],
          delegation: null,
          dsRecords: [],
        }}
      />,
    );
    expect(rows(markup)).toEqual([['Domain', 'example.de']]);
  });
});
