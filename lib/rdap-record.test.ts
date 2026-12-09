import { describe, expect, it } from 'vitest';

import { RdapRecord } from './rdap-record';

describe('RdapRecord', () => {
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

  it('has no registration date for a non-string eventDate, which Node would read as 2000', () => {
    const record = new RdapRecord({
      objectClassName: 'domain',
      events: [{ eventAction: 'registration', eventDate: 0 }],
    });

    expect(record.registeredAt).toBe('');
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
});
