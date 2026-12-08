import { describe, expect, it } from 'vitest';

import { rdapToText } from './rdap-text';

describe('rdapToText', () => {
  it('lists a gTLD answer under the labels of a WHOIS answer', () => {
    // Trimmed from https://rdap.verisign.com/net/v1/domain/cloudflare.net.
    expect(
      rdapToText({
        objectClassName: 'domain',
        handle: '1542998918_DOMAIN_NET-VRSN',
        ldhName: 'CLOUDFLARE.NET',
        status: ['client delete prohibited', 'server delete prohibited'],
        entities: [
          {
            roles: ['registrar'],
            publicIds: [{ type: 'IANA Registrar ID', identifier: '1910' }],
            vcardArray: [
              'vcard',
              [
                ['version', {}, 'text', '4.0'],
                ['fn', {}, 'text', 'Cloudflare, Inc.'],
              ],
            ],
            entities: [
              {
                roles: ['abuse'],
                vcardArray: [
                  'vcard',
                  [
                    ['version', {}, 'text', '4.0'],
                    ['fn', {}, 'text', ''],
                    ['tel', { type: 'voice' }, 'uri', 'tel:+1.6503198930'],
                    ['email', {}, 'text', 'registrar-abuse@cloudflare.com'],
                  ],
                ],
              },
            ],
          },
        ],
        events: [
          { eventAction: 'registration', eventDate: '2009-02-17T22:08:05Z' },
          { eventAction: 'expiration', eventDate: '2033-02-17T22:08:05Z' },
          { eventAction: 'last changed', eventDate: '2024-01-11T14:08:06Z' },
          {
            eventAction: 'last update of RDAP database',
            eventDate: '2026-12-08T15:15:15Z',
          },
        ],
        secureDNS: {
          delegationSigned: true,
          dsData: [
            { keyTag: 2371, algorithm: 13, digestType: 2, digest: '90F710A1' },
          ],
        },
        nameservers: [
          { ldhName: 'NS1.CLOUDFLARE.NET' },
          { ldhName: 'NS2.CLOUDFLARE.NET' },
        ],
      }),
    ).toBe(
      [
        'Domain Name: CLOUDFLARE.NET',
        'Registry Domain ID: 1542998918_DOMAIN_NET-VRSN',
        'Creation Date: 2009-02-17T22:08:05Z',
        'Registry Expiry Date: 2033-02-17T22:08:05Z',
        'Updated Date: 2024-01-11T14:08:06Z',
        'Last update of RDAP database: 2026-12-08T15:15:15Z',
        'Registrar: Cloudflare, Inc.',
        'Registrar IANA ID: 1910',
        'Registrar Abuse Contact Phone: +1.6503198930',
        'Registrar Abuse Contact Email: registrar-abuse@cloudflare.com',
        'Domain Status: client delete prohibited',
        'Domain Status: server delete prohibited',
        'Name Server: NS1.CLOUDFLARE.NET',
        'Name Server: NS2.CLOUDFLARE.NET',
        'DNSSEC: signedDelegation',
        'DNSSEC DS Data: 2371 13 2 90F710A1',
      ].join('\n'),
    );
  });

  it('names a registrar by its organization and joins its address', () => {
    // Trimmed from https://rdap.nic.ch/domain/google.ch.
    expect(
      rdapToText({
        objectClassName: 'domain',
        ldhName: 'google.ch',
        entities: [
          {
            roles: ['registrar'],
            vcardArray: [
              'vcard',
              [
                ['version', {}, 'text', '4.0'],
                ['org', {}, 'text', 'MarkMonitor'],
                [
                  'adr',
                  {},
                  'text',
                  [
                    '',
                    '',
                    '1120 S. Rackham Way',
                    'Meridian',
                    '',
                    'ID 83642',
                    'US',
                  ],
                ],
              ],
            ],
          },
        ],
        events: [{ eventAction: 'registration', eventDate: '1999-05-31' }],
        secureDNS: { delegationSigned: false },
      }),
    ).toBe(
      [
        'Domain Name: google.ch',
        'Creation Date: 1999-05-31',
        'Registrar: MarkMonitor',
        'Registrar Address: 1120 S. Rackham Way, Meridian, ID 83642, US',
        'DNSSEC: unsigned',
      ].join('\n'),
    );
  });

  it('lists a contact once per role and leaves out redacted ones', () => {
    expect(
      rdapToText({
        objectClassName: 'domain',
        ldhName: 'example.io',
        entities: [
          {
            roles: ['registrant', 'technical'],
            vcardArray: [
              'vcard',
              [
                ['fn', {}, 'text', 'Jane Doe'],
                ['org', { type: 'work' }, 'text', 'Example, Inc.'],
                // The country is only given as a parameter.
                ['adr', { cc: 'US' }, 'text', ['', '', '', '', 'CA', '', '']],
              ],
            ],
          },
          {
            roles: ['administrative'],
            vcardArray: [
              'vcard',
              [
                ['fn', {}, 'text', ''],
                ['org', {}, 'text', null],
                ['adr', {}, 'text', ['', '', '', '', '', '', '']],
              ],
            ],
          },
        ],
      }),
    ).toBe(
      [
        'Domain Name: example.io',
        'Registrant: Jane Doe',
        'Registrant Organization: Example, Inc.',
        'Registrant Address: CA, US',
        'Technical: Jane Doe',
        'Technical Organization: Example, Inc.',
        'Technical Address: CA, US',
      ].join('\n'),
    );
  });
});
