import { describe, expect, it } from 'vitest';

import { formatRelativeTime } from './relative-time';

describe('formatRelativeTime', () => {
  it.each([
    ['1997-09-15T04:00:00Z', '29 years ago'],
    ['2027-06-21T20:39:35Z', 'in 6 months'],
    ['2026-10-03T10:22:38Z', '2 months ago'],
    ['2026-11-20T12:00:00Z', '18 days ago'],
    ['2026-12-07T08:00:00Z', 'yesterday'],
    ['2026-12-08T15:13:05Z', 'today'],
    // Day words follow the calendar, not 24-hour spans.
    ['2026-12-06T17:00:00Z', '2 days ago'],
    ['2026-12-09T00:01:00Z', 'tomorrow'],
    // Never "next year" or "last month", which name a calendar period.
    ['2028-09-14T04:00:00Z', 'in 1 year'],
    ['2026-11-08T10:00:00Z', '1 month ago'],
    ['2027-12-08T10:00:00Z', 'in 1 year'],
    ['2027-12-07T10:00:00Z', 'in 11 months'],
  ])('reads %s as %s', (date, expected) => {
    expect(
      formatRelativeTime(new Date(date), new Date('2026-12-08T16:00:00Z')),
    ).toBe(expected);
  });
});
