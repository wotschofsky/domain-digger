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
