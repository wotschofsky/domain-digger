const DAY = 24 * 60 * 60 * 1000;

// Largest first; a month and a year are averages.
const UNITS: [unit: Intl.RelativeTimeFormatUnit, days: number][] = [
  ['year', 365.25],
  ['month', 30.44],
  ['day', 1],
];

const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

// "29 years ago", "in 6 months", "yesterday", "today".
export const formatRelativeTime = (date: Date, now: Date): string => {
  const days = (date.getTime() - now.getTime()) / DAY;
  const [unit, size] =
    UNITS.find(([, size]) => Math.abs(days) >= size) ?? UNITS[2];

  return formatter.format(Math.trunc(days / size), unit);
};
