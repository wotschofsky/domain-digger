import { describe, expect, it } from 'vitest';

import { describeStatus, readRdapDomain } from './rdap-record';

describe('readRdapDomain', () => {
  it('reads what the page shows of a gTLD answer, without the database date', () => {
    // Trimmed from https://rdap.verisign.com/net/v1/domain/cloudflare.net.
    expect(
      readRdapDomain({
        objectClassName: 'domain',
        handle: '1542998918_DOMAIN_NET-VRSN',
        ldhName: 'CLOUDFLARE.NET',
        status: ['client delete prohibited', 'server transfer prohibited'],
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
          { eventAction: 'expiration', eventDate: '2033-02-17T22:08:05Z' },
          {
            eventAction: 'last update of RDAP database',
            eventDate: '2026-12-08T15:15:15Z',
          },
          { eventAction: 'registration', eventDate: '2009-02-17T22:08:05Z' },
          { eventAction: 'last changed', eventDate: '2024-01-11T14:08:06Z' },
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
    ).toEqual({
      name: 'cloudflare.net',
      registryId: '1542998918_DOMAIN_NET-VRSN',
      events: [
        { label: 'Registered', date: '2009-02-17T22:08:05Z' },
        { label: 'Expires', date: '2033-02-17T22:08:05Z' },
        { label: 'Last changed', date: '2024-01-11T14:08:06Z' },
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
        {
          name: 'server transfer prohibited',
          description: 'The registry blocks transfers to another registrar.',
        },
      ],
      nameservers: ['ns1.cloudflare.net', 'ns2.cloudflare.net'],
      delegation: 'signedDelegation',
      dsRecords: [
        { keyTag: 2371, algorithm: 13, digestType: 2, digest: '90F710A1' },
      ],
    });
  });

  it('names a registrar by its organization and joins its address', () => {
    // Trimmed from https://rdap.nic.ch/domain/google.ch.
    expect(
      readRdapDomain({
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
                    '83642',
                    'US',
                  ],
                ],
              ],
            ],
          },
        ],
      }).contacts,
    ).toEqual([
      {
        role: 'Registrar',
        name: 'MarkMonitor',
        organization: '',
        ianaId: '',
        address: '1120 S. Rackham Way, Meridian, 83642, US',
        phone: '',
        email: '',
      },
    ]);
  });

  it('lists a contact with several roles once and leaves out redacted ones', () => {
    expect(
      readRdapDomain({
        objectClassName: 'domain',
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
      }).contacts,
    ).toEqual([
      {
        role: 'Registrant, technical',
        name: 'Jane Doe',
        organization: 'Example, Inc.',
        ianaId: '',
        address: 'CA, US',
        phone: '',
        email: '',
      },
    ]);
  });

  it('has empty lists for an answer that only names the domain', () => {
    expect(
      readRdapDomain({ objectClassName: 'domain', ldhName: 'example.de' }),
    ).toEqual({
      name: 'example.de',
      registryId: '',
      events: [],
      contacts: [],
      statuses: [],
      nameservers: [],
      delegation: null,
      dsRecords: [],
    });
  });
});

describe('describeStatus', () => {
  it.each([
    [
      'client hold',
      'The registrar has taken the domain out of the DNS, so it does not resolve.',
    ],
    ['serverUpdateProhibited', 'The registry blocks changes to the domain.'],
    ['active', 'In use and published in the DNS.'],
    ['pending transfer', 'A transfer to another registrar is in progress.'],
  ])('explains %s', (status, description) => {
    expect(describeStatus(status)).toBe(description);
  });

  it.each(['connect', 'client sneeze prohibited', 'constructor'])(
    'has no explanation for %s',
    (status) => {
      expect(describeStatus(status)).toBeNull();
    },
  );
});
