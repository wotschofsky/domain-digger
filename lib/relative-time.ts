const DAY = 24 * 60 * 60 * 1000;

const dayWords = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
// Always a number: "next year" would name a calendar year, not a distance.
const numbers = new Intl.RelativeTimeFormat('en', { numeric: 'always' });

const countMonths = (from: Date, to: Date) => {
  const months =
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    to.getUTCMonth() -
    from.getUTCMonth();

  return to.getUTCDate() < from.getUTCDate() ? months - 1 : months;
};

// "29 years ago", "in 6 months", "yesterday", "today". Counts whole months
// and days on the UTC calendar, not 30-day or 24-hour spans.
export const formatRelativeTime = (date: Date, now: Date): string => {
  const days =
    Math.floor(date.getTime() / DAY) - Math.floor(now.getTime() / DAY);
  const months = days < 0 ? -countMonths(date, now) : countMonths(now, date);

  if (Math.abs(months) >= 12) {
    return numbers.format(Math.trunc(months / 12), 'year');
  }

  return months
    ? numbers.format(months, 'month')
    : dayWords.format(days, 'day');
};
