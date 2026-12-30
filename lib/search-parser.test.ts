import { describe, expect, it } from 'vitest';

import { normalizeDomain, parseSearchInput } from './search-parser';

describe('normalizeDomain', () => {
  it('reduces a URL to its hostname', () => {
    expect(normalizeDomain('http://example.com')).toBe('example.com');
    expect(normalizeDomain('https://example.com')).toBe('example.com');

    expect(normalizeDomain('https://www.example.com/path')).toBe(
      'www.example.com',
    );
  });

  it('drops a trailing dot', () => {
    expect(normalizeDomain('example.com.')).toBe('example.com');
    expect(normalizeDomain('www.example.com.')).toBe('www.example.com');
  });

  it('lowercases the domain', () => {
    expect(normalizeDomain('EXAMPLE.COM')).toBe('example.com');
    expect(normalizeDomain('WWW.EXAMPLE.COM')).toBe('www.example.com');

    expect(normalizeDomain('Sub.Domain.Example.COM')).toBe(
      'sub.domain.example.com',
    );
  });

  it('converts Unicode labels to punycode and keeps punycode as is', () => {
    expect(normalizeDomain('xn--fiqs8s')).toBe('xn--fiqs8s'); // Chinese "中国"
    expect(normalizeDomain('münchen.de')).toBe('xn--mnchen-3ya.de');
  });

  it('trims whitespace', () => {
    expect(normalizeDomain('  example.com  ')).toBe('example.com');
    expect(normalizeDomain('\t\nexample.com\n\t')).toBe('example.com');
  });

  it('keeps a clean name that does not parse as a URL unchanged', () => {
    expect(normalizeDomain('invalid-url')).toBe('invalid-url');
    expect(normalizeDomain('example.com')).toBe('example.com');
  });

  it('drops only one trailing dot, even when nothing else remains', () => {
    expect(normalizeDomain('')).toBe('');
    expect(normalizeDomain('.')).toBe('');
    expect(normalizeDomain('..')).toBe('.');
  });
});

describe('parseSearchInput', () => {
  describe('empty input', () => {
    it('reads blank input as empty', () => {
      expect(parseSearchInput('')).toEqual({ type: 'empty' });
      expect(parseSearchInput('  ')).toEqual({ type: 'empty' });
      expect(parseSearchInput('\t\n')).toEqual({ type: 'empty' });
    });
  });

  describe('IP addresses', () => {
    it('reads an IPv4 address as an IP', () => {
      expect(parseSearchInput('8.8.8.8')).toEqual({
        type: 'ip',
        value: '8.8.8.8',
      });

      expect(parseSearchInput('192.168.1.1')).toEqual({
        type: 'ip',
        value: '192.168.1.1',
      });

      expect(parseSearchInput('127.0.0.1')).toEqual({
        type: 'ip',
        value: '127.0.0.1',
      });

      expect(parseSearchInput('255.255.255.255')).toEqual({
        type: 'ip',
        value: '255.255.255.255',
      });
    });

    it('reads an IPv6 address, zone index included, as an IP', () => {
      expect(parseSearchInput('2001:4860:4860::8888')).toEqual({
        type: 'ip',
        value: '2001:4860:4860::8888',
      });

      expect(parseSearchInput('::1')).toEqual({
        type: 'ip',
        value: '::1',
      });

      expect(parseSearchInput('::')).toEqual({
        type: 'ip',
        value: '::',
      });

      expect(parseSearchInput('fe80::1%lo0')).toEqual({
        type: 'ip',
        value: 'fe80::1%lo0',
      });
    });

    it.each([
      'http://185.159.33.154/',
      'http://185.159.33.154:443/',
      '185.159.33.154/',
      '185.159.33.154:443',
      '185.159.33.154:443/',
      '185.159.33.154:443/path?query=1',
    ])('reads the IPv4 host out of %s', (input) => {
      expect(parseSearchInput(input)).toEqual({
        type: 'ip',
        value: '185.159.33.154',
      });
    });

    it.each([
      'https://[2001:4860:4860::8888]/',
      'https://[2001:4860:4860::8888]:8443/',
      '[2001:4860:4860::8888]',
      '[2001:4860:4860::8888]:8443',
      '[2001:4860:4860::8888]:8443/',
    ])('reads the IPv6 host out of %s', (input) => {
      expect(parseSearchInput(input)).toEqual({
        type: 'ip',
        value: '2001:4860:4860::8888',
      });
    });

    it('rejects an out-of-range IPv4 host with a port', () => {
      expect(parseSearchInput('256.256.256.256:443')).toEqual({
        type: 'invalid',
      });
    });

    it.each([
      'user@2001:4860:4860::8888',
      'user@[2001:4860:4860::8888]:443',
      'http://user:password@[2001:4860:4860::8888]:443/',
    ])('ignores the user info in %s', (input) => {
      expect(parseSearchInput(input)).toEqual({
        type: 'ip',
        value: '2001:4860:4860::8888',
      });
    });

    it('trims whitespace around an IP', () => {
      expect(parseSearchInput('  8.8.8.8  ')).toEqual({
        type: 'ip',
        value: '8.8.8.8',
      });
    });
  });

  describe('domain names', () => {
    it('reads a valid domain as a domain', () => {
      expect(parseSearchInput('example.com')).toEqual({
        type: 'domain',
        value: 'example.com',
      });

      expect(parseSearchInput('www.example.com')).toEqual({
        type: 'domain',
        value: 'www.example.com',
      });

      expect(parseSearchInput('subdomain.example.co.uk')).toEqual({
        type: 'domain',
        value: 'subdomain.example.co.uk',
      });
    });

    it('returns the normalized domain', () => {
      expect(parseSearchInput('EXAMPLE.COM')).toEqual({
        type: 'domain',
        value: 'example.com',
      });

      expect(parseSearchInput('  www.example.com  ')).toEqual({
        type: 'domain',
        value: 'www.example.com',
      });

      expect(parseSearchInput('example.com.')).toEqual({
        type: 'domain',
        value: 'example.com',
      });
    });

    it('reads a URL as its hostname', () => {
      expect(parseSearchInput('https://example.com')).toEqual({
        type: 'domain',
        value: 'example.com',
      });

      expect(parseSearchInput('http://www.example.com/path')).toEqual({
        type: 'domain',
        value: 'www.example.com',
      });

      expect(
        parseSearchInput('https://sub.domain.example.com:8080/path?query=1'),
      ).toEqual({
        type: 'domain',
        value: 'sub.domain.example.com',
      });
    });

    it.each([
      'http://example.com/',
      'http://example.com:443/',
      'example.com/',
      'example.com:443',
      'example.com:443/',
      'example.com:443/path?query=1',
      'example.com:65535',
      'user@example.com:443',
    ])('reads the domain out of %s', (input) => {
      expect(parseSearchInput(input)).toEqual({
        type: 'domain',
        value: 'example.com',
      });
    });

    it('looks up the host of a URL whose path or query contains an IP', () => {
      expect(
        parseSearchInput('https://www.example.com/?y=ipr:192.0.2.1:1793711503'),
      ).toEqual({ type: 'domain', value: 'www.example.com' });

      expect(parseSearchInput('example.com/8.8.8.8')).toEqual({
        type: 'domain',
        value: 'example.com',
      });
    });

    it.each([
      'example.com/@other.org',
      'example.com?email=user@other.org',
      'user@example.com/@other.org',
      'user@example.com:443/path?next=@other.org/',
      'user:password@example.com:443/@other.org',
      'mailto:user@example.com?cc=user@other.org',
    ])('ignores the domain after the host in %s', (input) => {
      expect(parseSearchInput(input)).toEqual({
        type: 'domain',
        value: 'example.com',
      });
    });

    it.each([
      'example.com:65536/@other.org',
      'http://example.com:65536/@other.org',
      '[8.8.8.8]:443/@other.org/',
      'http://localhost/@other.org',
    ])('does not fall back to the domain in the path of %s', (input) => {
      expect(parseSearchInput(input)).toEqual({ type: 'invalid' });
    });

    it('keeps a wildcard prefix', () => {
      expect(parseSearchInput('*.example.com')).toEqual({
        type: 'domain',
        value: '*.example.com',
      });
    });

    it('returns a Unicode domain in punycode', () => {
      expect(parseSearchInput('xn--fiqs8s')).toEqual({
        type: 'domain',
        value: 'xn--fiqs8s',
      });

      expect(parseSearchInput('münchen.de')).toEqual({
        type: 'domain',
        value: 'xn--mnchen-3ya.de',
      });
    });
  });

  describe('email addresses', () => {
    it('reads an email address as its domain', () => {
      expect(parseSearchInput('user@example.com')).toEqual({
        type: 'domain',
        value: 'example.com',
      });

      expect(parseSearchInput('test.user@subdomain.example.com')).toEqual({
        type: 'domain',
        value: 'subdomain.example.com',
      });

      expect(parseSearchInput('user+tag@example.co.uk')).toEqual({
        type: 'domain',
        value: 'example.co.uk',
      });
    });

    it('reads the domain of a tagged or Unicode email address', () => {
      expect(parseSearchInput('user.name+tag@sub.domain.example.com')).toEqual({
        type: 'domain',
        value: 'sub.domain.example.com',
      });

      expect(parseSearchInput('test@münchen.de')).toEqual({
        type: 'domain',
        value: 'xn--mnchen-3ya.de',
      });
    });

    it('reads the domain of an email address with a slash', () => {
      expect(parseSearchInput('first/last@example.com')).toEqual({
        type: 'domain',
        value: 'example.com',
      });
    });

    it('reads an email without a domain as invalid and a bare @domain as the domain', () => {
      expect(parseSearchInput('user@')).toEqual({
        type: 'invalid',
      });

      expect(parseSearchInput('@example.com')).toEqual({
        type: 'domain',
        value: 'example.com',
      });
    });
  });

  describe('invalid input', () => {
    it('rejects names without a known TLD or with a leading hyphen or dot', () => {
      expect(parseSearchInput('invalid')).toEqual({
        type: 'invalid',
      });

      expect(parseSearchInput('example')).toEqual({
        type: 'invalid',
      });

      expect(parseSearchInput('-example.com')).toEqual({
        type: 'invalid',
      });

      expect(parseSearchInput('.com')).toEqual({
        type: 'invalid',
      });
    });

    it('rejects out-of-range or truncated IPv4 addresses', () => {
      expect(parseSearchInput('256.256.256.256')).toEqual({
        type: 'invalid',
      });

      expect(parseSearchInput('192.168.1')).toEqual({
        type: 'invalid',
      });
    });

    it.each([
      'http://example.com:65536',
      'example.com:65536',
      'user@example.com:65536',
      '8.8.8.8:65536',
      '[2001:4860:4860::8888]:65536',
    ])('rejects the out-of-range port in %s', (input) => {
      expect(parseSearchInput(input)).toEqual({ type: 'invalid' });
    });

    it.each(['[8.8.8.8]', '[8.8.8.8]:443', 'http://[8.8.8.8]/'])(
      'rejects the bracketed IPv4 address in %s',
      (input) => {
        expect(parseSearchInput(input)).toEqual({ type: 'invalid' });
      },
    );

    it('rejects an empty label or an underscore inside a label', () => {
      expect(parseSearchInput('example..com')).toEqual({
        type: 'invalid',
      });

      expect(parseSearchInput('exa_mple.com')).toEqual({
        type: 'invalid',
      });
    });
  });

  describe('edge cases', () => {
    it('reads the domain out of input with several @ signs', () => {
      expect(parseSearchInput('multiple@signs@example.com')).toEqual({
        type: 'domain',
        value: 'example.com',
      });
    });

    it('accepts a domain with many labels', () => {
      expect(
        parseSearchInput('very.long.subdomain.with.many.parts.example.com'),
      ).toEqual({
        type: 'domain',
        value: 'very.long.subdomain.with.many.parts.example.com',
      });
    });

    it('converts Cyrillic and Chinese domains to punycode', () => {
      expect(parseSearchInput('тест.рф')).toEqual({
        type: 'domain',
        value: 'xn--e1aybc.xn--p1ai',
      });

      expect(parseSearchInput('测试.中国')).toEqual({
        type: 'domain',
        value: 'xn--0zwm56d.xn--fiqs8s',
      });
    });
  });
});
