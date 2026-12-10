import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { RdapRecord } from '@/lib/rdap-record';

import { RdapRecordView } from './rdap-record';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));

const readRows = (markup: string) => {
  const container = document.createElement('div');
  container.innerHTML = markup;
  return [...container.querySelectorAll('tbody > tr')].map((row) =>
    [...row.querySelectorAll('td')].map((cell) => cell.textContent),
  );
};

describe('RdapRecordView', () => {
  it('lists the record with dates and statuses explained', () => {
    const markup = renderToStaticMarkup(
      <RdapRecordView
        server="rdap.verisign.com"
        now={new Date('2026-12-08T16:00:00Z')}
        record={
          new RdapRecord({
            objectClassName: 'domain',
            ldhName: 'CLOUDFLARE.NET',
            handle: '1542998918_DOMAIN_NET-VRSN',
            events: [
              {
                eventAction: 'registration',
                eventDate: '2009-02-17T22:08:05Z',
              },
              { eventAction: 'expiration', eventDate: 'unknown' },
            ],
            entities: [
              {
                roles: ['registrar'],
                publicIds: [{ type: 'IANA Registrar ID', identifier: '1910' }],
                vcardArray: ['vcard', [['fn', {}, 'text', 'Cloudflare, Inc.']]],
                entities: [
                  {
                    roles: ['abuse'],
                    vcardArray: [
                      'vcard',
                      [
                        ['tel', {}, 'uri', 'tel:+1.6503198930'],
                        ['email', {}, 'text', 'registrar-abuse@cloudflare.com'],
                      ],
                    ],
                  },
                ],
              },
            ],
            status: ['client delete prohibited', 'connect'],
            nameservers: [{ ldhName: 'NS1.CLOUDFLARE.NET.' }],
            secureDNS: {
              delegationSigned: true,
              dsData: [
                {
                  keyTag: 2371,
                  algorithm: 13,
                  digestType: 2,
                  digest: '90F710A1',
                },
              ],
            },
          })
        }
      />,
    );
    expect(readRows(markup)).toEqual([
      ['Domain', 'cloudflare.netRegistry ID 1542998918_DOMAIN_NET-VRSN'],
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
      ['Name servers', 'ns1.cloudflare.net'],
      ['DNSSEC', 'SignedDS key tag 2371 · ECDSAP256SHA256 · SHA-256'],
    ]);
  });

  it('leaves out rows the registry gave nothing for', () => {
    const markup = renderToStaticMarkup(
      <RdapRecordView
        server="rdap.denic.de"
        now={new Date('2026-12-08T16:00:00Z')}
        record={
          new RdapRecord({ objectClassName: 'domain', ldhName: 'example.de' })
        }
      />,
    );
    expect(readRows(markup)).toEqual([['Domain', 'example.de']]);
  });

  it('links only the name servers the lookup pages accept', () => {
    const markup = renderToStaticMarkup(
      <RdapRecordView
        server="rdap.example"
        now={new Date('2026-12-08T16:00:00Z')}
        record={
          new RdapRecord({
            objectClassName: 'domain',
            nameservers: [
              { ldhName: 'ns1.example.com' },
              { unicodeName: 'ns1.bücher.example' },
            ],
          })
        }
      />,
    );
    const container = document.createElement('div');
    container.innerHTML = markup;
    expect(
      [...container.querySelectorAll('li')].map((item) => [
        item.textContent,
        item.querySelector('a')?.getAttribute('href'),
      ]),
    ).toEqual([
      ['ns1.example.com', '/lookup/ns1.example.com'],
      ['ns1.bücher.example', undefined],
    ]);
  });

  it('shows the web form a registry publishes in place of a redacted email', () => {
    const markup = renderToStaticMarkup(
      <RdapRecordView
        server="rdap.example"
        now={new Date('2026-12-08T16:00:00Z')}
        record={
          new RdapRecord({
            objectClassName: 'domain',
            entities: [
              {
                roles: ['registrant'],
                vcardArray: [
                  'vcard',
                  [
                    [
                      'contact-uri',
                      {},
                      'uri',
                      'https://registrar.example/contact',
                    ],
                  ],
                ],
              },
            ],
          })
        }
      />,
    );
    expect(readRows(markup)).toEqual([
      ['Registrant', 'https://registrar.example/contact'],
    ]);
  });

  it('shows DS records the registry lists without the delegationSigned flag', () => {
    const markup = renderToStaticMarkup(
      <RdapRecordView
        server="rdap.example"
        now={new Date('2026-12-08T16:00:00Z')}
        record={
          new RdapRecord({
            objectClassName: 'domain',
            secureDNS: {
              dsData: [
                { keyTag: 2371, algorithm: 13, digestType: 2, digest: '90F7' },
              ],
            },
          })
        }
      />,
    );
    expect(readRows(markup)).toEqual([
      ['DNSSEC', 'SignedDS key tag 2371 · ECDSAP256SHA256 · SHA-256'],
    ]);
  });

  it('offers no raw response when the answer is nested too deep to format', () => {
    const markup = renderToStaticMarkup(
      <RdapRecordView
        server="rdap.example"
        now={new Date('2026-12-08T16:00:00Z')}
        record={
          new RdapRecord({
            objectClassName: 'domain',
            ldhName: 'example.com',
            notices: JSON.parse('['.repeat(20_000) + ']'.repeat(20_000)),
          })
        }
      />,
    );
    expect(markup).not.toContain('View Raw Response');
    expect(readRows(markup)).toEqual([['Domain', 'example.com']]);
  });
});
