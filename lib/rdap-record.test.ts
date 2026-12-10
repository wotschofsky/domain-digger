import { describe, expect, it } from 'vitest';

import { RdapRecord, toDay } from './rdap-record';

describe('toDay', () => {
  it.each([
    ['2020-06-01T00:00:00+02:00', '2020-06-01'],
    ['2009-02-17', '2009-02-17'],
    ['unknown', null],
    ['2020-13-45T00:00:00Z', null],
    // JavaScript reads these as dates the registry never wrote.
    ['0', null],
    ['Feb 17 2009', null],
    ['2026-02-31T12:00:00Z', null],
  ])('reads %s as %s', (timestamp, day) => {
    expect(toDay(timestamp)).toBe(day);
  });
});

describe('RdapRecord', () => {
  it('names a domain and its name servers by their Unicode form when the registry sends no LDH name', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      unicodeName: 'bücher.example',
      nameservers: [{ unicodeName: 'ns1.bücher.example' }],
    });

    expect(record.name).toBe('bücher.example');
    expect(record.nameservers).toEqual(['ns1.bücher.example']);
  });

  it('reads the registrar and the registration date of a gTLD answer', () => {
    // Trimmed from https://rdap.verisign.com/com/v1/domain/google.com.
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrar'],
          vcardArray: [
            'vcard',
            [
              ['version', {}, 'text', '4.0'],
              ['fn', {}, 'text', 'MarkMonitor Inc.'],
            ],
          ],
        },
      ],
      events: [
        { eventAction: 'expiration', eventDate: '2028-09-14T04:00:00Z' },
        { eventAction: 'registration', eventDate: '1997-09-15T04:00:00Z' },
      ],
    });

    expect(record.registrar).toBe('MarkMonitor Inc.');
    expect(record.registeredAt).toBe('1997-09-15T04:00:00Z');
  });

  it('names a registrar that .ch and .li list by its organization only', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrar'],
          vcardArray: ['vcard', [['org', {}, 'text', 'MarkMonitor']]],
        },
      ],
    });

    expect(record.registrar).toBe('MarkMonitor');
  });

  it('names a registrar by the first component of a structured organization', () => {
    // RFC 6350 §6.6.4: the name, then organizational units.
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrar'],
          vcardArray: [
            'vcard',
            [
              ['fn', {}, 'text', ''],
              ['org', {}, 'text', ['Example Registrar', 'Registry Department']],
            ],
          ],
        },
      ],
    });

    expect(record.registrar).toBe('Example Registrar');
  });

  it('reads FN as plain text, so a malformed array FN gives way to ORG', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrar'],
          vcardArray: [
            'vcard',
            [
              ['fn', {}, 'text', ['Wrong name']],
              ['org', {}, 'text', 'Example Registrar'],
            ],
          ],
        },
      ],
    });

    expect(record.registrar).toBe('Example Registrar');
  });

  it('reads a numeric eventDate as its text, which toDay reads no day from', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      events: [{ eventAction: 'registration', eventDate: 0 }],
    });

    expect(record.registeredAt).toBe('0');
  });

  it('lists the web form a registry publishes in place of a redacted email', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrant'],
          vcardArray: [
            'vcard',
            [
              ['fn', {}, 'text', ''],
              ['contact-uri', {}, 'uri', 'https://registrar.example/contact'],
            ],
          ],
        },
      ],
    });

    expect(record.contacts).toEqual([
      {
        role: 'Registrant',
        name: '',
        organization: '',
        ianaId: '',
        address: '',
        phone: '',
        email: '',
        contactUri: 'https://registrar.example/contact',
      },
    ]);
  });

  it.each([
    ['a jCard without its property list', ['vcard', null]],
    ['an empty jCard', []],
    ['a jCard of only its tag', ['vcard']],
    ['a null property', ['vcard', [null]]],
    ['a property cut short', ['vcard', [['fn']]]],
    [
      'an fn nested 20,000 arrays deep',
      [
        'vcard',
        [
          [
            'fn',
            {},
            'text',
            JSON.parse('['.repeat(20_000) + ']'.repeat(20_000)),
          ],
        ],
      ],
    ],
  ])('reads no registrar, without throwing, from %s', (_, vcardArray) => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [{ roles: ['registrar'], vcardArray }],
    });

    expect(record.registrar).toBe('');
  });

  it.each([
    ['events that are not a list', { events: {} }],
    ['a null event', { events: [null] }],
    ['a null entity', { entities: [null] }],
    ['a null secureDNS', { secureDNS: null }],
  ])('reads empty, without throwing, from %s', (_, members) => {
    const record = new RdapRecord({ objectClassName: 'domain', ...members });

    expect([record.registeredAt, record.registrar, record.delegation]).toEqual([
      '',
      '',
      null,
    ]);
  });

  it('keeps the registrar when another entity is malformed', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        { roles: ['registrant'], vcardArray: ['vcard', null] },
        {
          roles: ['registrar'],
          vcardArray: ['vcard', [['fn', {}, 'text', 'MarkMonitor Inc.']]],
        },
      ],
    });

    expect(record.registrar).toBe('MarkMonitor Inc.');
  });

  it('does not take another contact for the registrar', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrant'],
          vcardArray: ['vcard', [['fn', {}, 'text', 'Jane Doe']]],
        },
      ],
    });

    expect(record.registrar).toBe('');
  });

  it.each([
    [true, 'signedDelegation'],
    [false, 'unsigned'],
  ])(
    'words a delegation with delegationSigned %s like gTLD WHOIS: %s',
    (delegationSigned, delegation) => {
      const record = new RdapRecord({
        objectClassName: 'domain',
        secureDNS: { delegationSigned },
      });

      expect(record.delegation).toBe(delegation);
    },
  );

  it('reads listed DS records without the delegationSigned flag as a signed delegation', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      secureDNS: {
        dsData: [
          { keyTag: 2371, algorithm: 13, digestType: 2, digest: '90F7' },
        ],
      },
    });

    expect(record.delegation).toBe('signedDelegation');
  });

  it('reads as empty what DENIC leaves out: registrar, date and DNSSEC', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      events: [
        { eventAction: 'last changed', eventDate: '2018-03-12T21:44:25+01:00' },
      ],
      entities: [],
    });

    expect(record.registrar).toBe('');
    expect(record.registeredAt).toBe('');
    expect(record.delegation).toBeNull();
  });

  it('reads what the WHOIS page lists of a gTLD answer, without the database date', () => {
    // Trimmed from https://rdap.verisign.com/net/v1/domain/cloudflare.net.
    const record = new RdapRecord({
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
        { eventAction: 'transfer', eventDate: '2019-05-02T10:00:00Z' },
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
    });

    expect(record.name).toBe('cloudflare.net');
    expect(record.registryId).toBe('1542998918_DOMAIN_NET-VRSN');
    expect(record.events).toEqual([
      { label: 'Registered', date: '2009-02-17T22:08:05Z' },
      { label: 'Expires', date: '2033-02-17T22:08:05Z' },
      { label: 'Last changed', date: '2024-01-11T14:08:06Z' },
      { label: 'Transfer', date: '2019-05-02T10:00:00Z' },
    ]);
    expect(record.contacts).toEqual([
      {
        role: 'Registrar',
        name: 'Cloudflare, Inc.',
        organization: '',
        ianaId: '1910',
        address: '',
        phone: '',
        email: '',
        contactUri: '',
      },
      {
        role: 'Registrar abuse contact',
        name: '',
        organization: '',
        ianaId: '',
        address: '',
        phone: '+1.6503198930',
        email: 'registrar-abuse@cloudflare.com',
        contactUri: '',
      },
    ]);
    expect(record.statuses).toEqual([
      {
        name: 'client delete prohibited',
        description: 'The registrar blocks deletion of the domain.',
      },
      {
        name: 'server transfer prohibited',
        description: 'The registry blocks transfers to another registrar.',
      },
    ]);
    expect(record.nameservers).toEqual([
      'ns1.cloudflare.net',
      'ns2.cloudflare.net',
    ]);
    expect(record.dsRecords).toEqual([
      { keyTag: 2371, algorithm: 13, digestType: 2, digest: '90F710A1' },
    ]);
  });

  it('joins the address of a contact named by its organization', () => {
    // Trimmed from https://rdap.nic.ch/domain/google.ch.
    const record = new RdapRecord({
      objectClassName: 'domain',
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
                ['', '', '1120 S. Rackham Way', 'Meridian', '', '83642', 'US'],
              ],
            ],
          ],
        },
      ],
    });

    expect(record.contacts).toEqual([
      {
        role: 'Registrar',
        name: 'MarkMonitor',
        organization: '',
        ianaId: '',
        address: '1120 S. Rackham Way, Meridian, 83642, US',
        phone: '',
        email: '',
        contactUri: '',
      },
    ]);
  });

  it('lists a contact with several roles once and leaves out a redacted one', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrant', 'technical'],
          vcardArray: [
            'vcard',
            [
              ['fn', {}, 'text', 'Jane Doe'],
              ['org', { type: 'work' }, 'text', ['Example, Inc.', 'Legal']],
              // The country is only given as a parameter, the street in parts.
              [
                'adr',
                { cc: 'US' },
                'text',
                ['', '', ['1 Main St', 'Suite 2'], '', 'CA', '', ''],
              ],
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
    });

    expect(record.contacts).toEqual([
      {
        role: 'Registrant, technical',
        name: 'Jane Doe',
        organization: 'Example, Inc.',
        ianaId: '',
        address: '1 Main St, Suite 2, CA, US',
        phone: '',
        email: '',
        contactUri: '',
      },
    ]);
  });

  it('lists nothing on the WHOIS page beyond the name for an answer that only names the domain', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      ldhName: 'example.de',
    });

    expect(record.name).toBe('example.de');
    expect(record.registryId).toBe('');
    expect(record.events).toEqual([]);
    expect(record.contacts).toEqual([]);
    expect(record.statuses).toEqual([]);
    expect(record.nameservers).toEqual([]);
    expect(record.dsRecords).toEqual([]);
  });

  it.each([
    ['a status that is not a list', { status: 'active' }],
    ['a null status', { status: [null] }],
    ['a null nameserver', { nameservers: [null] }],
    ['an event without a date', { events: [{ eventAction: 'expiration' }] }],
    ['an event without an action', { events: [{ eventDate: '2020-01-01' }] }],
    ['an entity without details', { entities: [{ roles: 'registrar' }] }],
    ['a DS record without numbers', { secureDNS: { dsData: [{}, null] } }],
    [
      'an entity nested 20,000 entities deep',
      {
        entities: [
          JSON.parse(
            '{"entities":['.repeat(20_000) + '{}' + ']}'.repeat(20_000),
          ),
        ],
      },
    ],
    [
      'an address nested 20,000 arrays deep',
      {
        entities: [
          {
            vcardArray: [
              'vcard',
              [
                [
                  'adr',
                  {},
                  'text',
                  JSON.parse('['.repeat(20_000) + ']'.repeat(20_000)),
                ],
              ],
            ],
          },
        ],
      },
    ],
  ])('lists nothing, without throwing, from %s', (_, members) => {
    const record = new RdapRecord({ objectClassName: 'domain', ...members });

    expect([
      record.events,
      record.contacts,
      record.statuses,
      record.nameservers,
      record.dsRecords,
    ]).toEqual([[], [], [], [], []]);
  });

  it.each([
    [
      'client hold',
      'The registrar has taken the domain out of the DNS, so it does not resolve.',
    ],
    ['serverUpdateProhibited', 'The registry blocks changes to the domain.'],
    ['active', 'In use and published in the DNS.'],
    ['pending transfer', 'A transfer to another registrar is in progress.'],
    ['connect', null],
    ['client sneeze prohibited', null],
    ['client update', null],
    ['constructor', null],
  ])('explains the status %s as %s', (name, description) => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      status: [name],
    });

    expect(record.statuses).toEqual([{ name, description }]);
  });

  it('reads an address given only as a label (RFC 9083 appendix C)', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrant'],
          vcardArray: [
            'vcard',
            [
              [
                'adr',
                { label: '123 Maple Ave\nVancouver BC 1239\n', cc: 'CA' },
                'text',
                ['', '', '', '', '', '', ''],
              ],
            ],
          ],
        },
      ],
    });

    expect(record.contacts).toMatchObject([
      { role: 'Registrant', address: '123 Maple Ave, Vancouver BC 1239, CA' },
    ]);
  });

  it('prefers the address label over components that hold only the country', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrant'],
          vcardArray: [
            'vcard',
            [
              [
                'adr',
                { label: '123 Maple Ave\nVancouver BC 1239\nCanada' },
                'text',
                ['', '', '', '', '', '', 'Canada'],
              ],
            ],
          ],
        },
      ],
    });

    expect(record.contacts).toMatchObject([
      {
        role: 'Registrant',
        address: '123 Maple Ave, Vancouver BC 1239, Canada',
      },
    ]);
  });

  it('reads the address components when the label is not text', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      entities: [
        {
          roles: ['registrant'],
          vcardArray: [
            'vcard',
            [
              [
                'adr',
                { label: 123 },
                'text',
                ['', '', '1 Main St', 'Ottawa', 'ON', 'K1A 0B1', ''],
              ],
            ],
          ],
        },
      ],
    });

    expect(record.contacts).toMatchObject([
      { role: 'Registrant', address: '1 Main St, Ottawa, ON, K1A 0B1' },
    ]);
  });

  it('has no raw text, without throwing, for an answer nested too deep to format', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      notices: JSON.parse('['.repeat(20_000) + ']'.repeat(20_000)),
    });

    expect(record.raw).toBe('');
  });

  it('keeps the answer as indented JSON', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      ldhName: 'EXAMPLE.COM',
    });

    expect(record.raw).toBe(
      '{\n  "objectClassName": "domain",\n  "ldhName": "EXAMPLE.COM"\n}',
    );
  });
});
