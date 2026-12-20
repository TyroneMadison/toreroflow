import { addDays, daysBetween, EDGE, followDay, growStrip, mondayOf, stripAround, stripFor } from "./weekStrip";

/** Local so the file stays part of the app's typecheck without pulling in node types. */
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    if (actual !== expected) throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  },
};
const day = (d: Date) => d.toDateString();

// Saturday Dec 19 2026 sits in the week of Monday Dec 14.
const sat = new Date(2026, 11, 19, 15, 30);
assert.equal(day(mondayOf(sat)), day(new Date(2026, 11, 14)), "Monday of the week");
assert.equal(day(mondayOf(new Date(2026, 11, 20))), day(new Date(2026, 11, 14)), "Sunday ends the week");

const s = stripAround(sat);
assert.equal(day(s.start), day(new Date(2026, 10, 30)), "two weeks before the Monday");
assert.equal(s.days, 49, "seven weeks loaded");
assert.equal(daysBetween(s.start, mondayOf(sat)), 14, "the anchor week starts at index 14");

// Across the March DST change the days stay whole and midnight stays midnight.
assert.equal(daysBetween(new Date(2026, 2, 7), new Date(2026, 2, 9)), 2, "DST spring forward");
assert.equal(daysBetween(new Date(2026, 10, 0), new Date(2026, 10, 2)), 2, "DST fall back");
assert.equal(addDays(new Date(2026, 2, 7), 2).getHours(), 0, "still midnight after DST");

// Near the left end: fourteen days go on the front and the view shifts by them.
const left = growStrip(s, EDGE - 1, 7)!;
assert.equal(left.shift, 14, "prepend shift");
assert.equal(left.strip.days, 63, "prepend length");
assert.equal(day(left.strip.start), day(addDays(s.start, -14)), "prepend start");
// Near the right end: fourteen go on the back and nothing shifts.
const right = growStrip(s, 49 - 7 - EDGE + 1, 7)!;
assert.equal(right.shift, 0, "append shift");
assert.equal(right.strip.days, 63, "append length");
assert.equal(growStrip(s, 14, 7), null, "middle stays");

// Jumps: inside is a plain scroll, nearby grows, far away starts afresh.
assert.equal(stripFor(s, sat), null, "already loaded");
const back = stripFor(s, new Date(2026, 11, 7))!; // one arrow press back from Dec 14
assert.equal(back.shift, 7, "a week back grows the front by a week");
assert.equal(back.strip.days, 56, "and keeps the rest");
const far = stripFor(s, new Date(2027, 11, 1))!;
assert.equal(far.shift, null, "a year away starts afresh");
assert.equal(far.strip.days, 49, "with a fresh seven weeks");

// Phone: the chosen day follows the strip, keeping its weekday.
const wed = new Date(2026, 11, 16);
assert.equal(day(followDay(wed, new Date(2026, 11, 14), 7)), day(wed), "on screen: kept");
assert.equal(day(followDay(wed, new Date(2026, 11, 21), 7)), day(new Date(2026, 11, 23)), "a week on: next Wednesday");
assert.equal(day(followDay(wed, new Date(2026, 11, 18), 7)), day(new Date(2026, 11, 23)), "mid-week start: the Wednesday showing");
assert.equal(day(followDay(wed, new Date(2026, 10, 30), 7)), day(new Date(2026, 11, 2)), "two weeks back");
assert.equal(day(followDay(wed, new Date(2027, 0, 4), 7)), day(new Date(2027, 0, 6)), "across the new year");

console.log("weekStrip.check: ok");
