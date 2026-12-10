import { describe, expect, it } from 'vitest';

import { getVisitorIp, isUserBot } from './api';

describe('getVisitorIp', () => {
  it('takes the visitor IP from the first x-forwarded-for entry, not the proxies after it', () => {
    const headers = new Headers({
      'x-forwarded-for': '192.168.1.1, 192.168.1.2',
    });

    const ip = getVisitorIp(headers);
    expect(ip).toBe('192.168.1.1');
  });

  it('falls back to 127.0.0.1 without x-forwarded-for', () => {
    const headers = new Headers();

    const ip = getVisitorIp(headers);
    expect(ip).toBe('127.0.0.1');
  });
});

describe('isUserBot', () => {
  it('flags a crawler user agent as a bot', () => {
    const headers = new Headers({
      'User-Agent':
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    });

    const { isBot, userAgent } = isUserBot(headers);
    expect(isBot).toBe(true);
    expect(userAgent).toBe(
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    );
  });

  it('lets a browser user agent through as human', () => {
    const headers = new Headers({
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/58.0.3029.110 Safari/537.36',
    });

    const { isBot, userAgent } = isUserBot(headers);
    expect(isBot).toBe(false);
    expect(userAgent).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/58.0.3029.110 Safari/537.36',
    );
  });

  it('treats a request without a user agent as a bot', () => {
    const headers = new Headers();

    const { isBot, userAgent } = isUserBot(headers);
    expect(isBot).toBe(true);
    expect(userAgent).toBeNull();
  });
});
