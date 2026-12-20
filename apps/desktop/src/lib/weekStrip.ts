/**
 * The desktop week view is one continuous strip of days, seven to a screen,
 * scrolled sideways. These are the date sums behind it: which days are
 * loaded, when to load more, and how far the view shifts when it does.
 */

export interface Strip {
  /** Local midnight of the first loaded day. */
  start: Date;
  days: number;
}

/** Days loaded before the anchor's Monday, the initial length, and each top-up. */
const BACK = 14;
const SPAN = 49;
const GROW = 14;
/** Load more once the view comes within this many days of either end. */
export const EDGE = 5;
/** Past this many days, a far jump starts a fresh strip instead of growing one. */
const MAX_DAYS = 182;

export const startOfDay = (d: Date): Date => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};

export const mondayOf = (d: Date): Date => {
  const x = startOfDay(d);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
};

/** Keeps local midnight across a daylight saving change, unlike adding 86,400,000. */
export const addDays = (d: Date, n: number): Date => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};

/** Whole local days from a to b. A DST day is 23 or 25 hours, so round. */
export const daysBetween = (a: Date, b: Date): number =>
  Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / 86_400_000);

/** Two weeks back and four ahead of the week holding `day`. */
export const stripAround = (day: Date): Strip => ({ start: addDays(mondayOf(day), -BACK), days: SPAN });

/**
 * More days once the view nears an end. `first` is the index of the leftmost
 * visible day and `count` how many fit. `shift` is how many days went on the
 * front, which the caller adds to scrollLeft so the view stays put.
 */
export function growStrip(s: Strip, first: number, count: number): { strip: Strip; shift: number } | null {
  if (first < EDGE) return { strip: { start: addDays(s.start, -GROW), days: s.days + GROW }, shift: GROW };
  if (first + count > s.days - EDGE) return { strip: { start: s.start, days: s.days + GROW }, shift: 0 };
  return null;
}

/**
 * The strip that holds `day` with room either side, for the arrows and Today.
 * Null when the current one already does. A nearby day grows the strip so
 * the scroll there can glide; a far one starts afresh (`shift` is then null:
 * nothing on screen is kept).
 */
export function stripFor(s: Strip, day: Date): { strip: Strip; shift: number | null } | null {
  const want = stripAround(day);
  const end = addDays(s.start, s.days);
  const wantEnd = addDays(want.start, want.days);
  const start = want.start < s.start ? want.start : s.start;
  const stop = wantEnd > end ? wantEnd : end;
  if (start.getTime() === s.start.getTime() && stop.getTime() === end.getTime()) return null;
  const days = daysBetween(start, stop);
  if (days > MAX_DAYS) return { strip: want, shift: null };
  return { strip: { start, days }, shift: daysBetween(start, s.start) };
}

/**
 * Phone: the chosen day once the strip is scrolled. Kept while it is on
 * screen, otherwise the same weekday in the days now showing, the way the
 * old swipe moved a week at a time.
 */
export function followDay(day: Date, first: Date, count: number): Date {
  const off = daysBetween(first, day);
  if (off >= 0 && off < count) return day;
  return addDays(first, Math.min(count - 1, ((off % 7) + 7) % 7));
}
