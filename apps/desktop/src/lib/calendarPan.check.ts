import { LEFT_SKIP, PAN_THRESHOLD, panStep, startsPan, type Pan } from "./calendarPan";

/** Local so the file stays part of the app's typecheck without pulling in node types. */
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    if (actual !== expected) throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  },
};

/** A pretend element that sits inside whatever these selectors match. */
const at = (...inside: string[]) => ({
  closest: (sel: string) => (sel.split(",").some((s) => inside.includes(s.trim())) ? {} : null),
});
const empty = at(".col", ".colhead");

// Which button pans from where.
assert.equal(startsPan("mouse", 0, empty), true, "left on empty space");
assert.equal(startsPan("mouse", 2, empty), true, "right on empty space");
assert.equal(startsPan("mouse", 2, at(".ev", '[draggable="true"]')), true, "right on a card");
assert.equal(startsPan("mouse", 2, at("button")), true, "right on a control");
assert.equal(startsPan("mouse", 0, at(".ev", '[draggable="true"]')), false, "left on a movable card drags the card");
assert.equal(startsPan("mouse", 0, at(".ev")), false, "left on a locked card stays a click");
assert.equal(startsPan("mouse", 0, at(".ghost-ev")), false, "left on + Add post");
for (const c of ["button", "a", "input", "label", '[role="checkbox"]']) assert.equal(startsPan("mouse", 0, at(c)), false, `left on ${c}`);
assert.equal(startsPan("mouse", 0, at(".mcal-day", "button")), true, "left on a phone strip day pans");
assert.equal(startsPan("mouse", 1, empty), false, "middle button");
assert.equal(startsPan("touch", 0, empty), false, "touch scrolls natively");
assert.equal(startsPan("pen", 2, empty), false, "pen scrolls natively");
assert.equal(startsPan("mouse", 0, null), false, "no target");
assert.equal(LEFT_SKIP.includes(".ev"), true, "cards are in the skip list");

// The step: nothing inside the threshold, then the hand's step reversed.
const p: Pan = { x: 100, y: 100, moved: false };
assert.equal(panStep(p, 103, 102), null, "a wobble is still a click");
assert.equal(p.moved, false, "not moved yet");
const first = panStep(p, 100 - PAN_THRESHOLD, 100)!;
assert.equal(first.left, PAN_THRESHOLD, "dragging left scrolls right");
assert.equal(first.top, 0, "no vertical step");
assert.equal(p.moved, true, "now a pan");
const small = panStep(p, 94, 99)!;
assert.equal(small.left, 1, "once panning, every pixel counts");
assert.equal(small.top, 1, "dragging up scrolls down");
const back = panStep(p, 120, 110)!;
assert.equal(back.left, -26, "dragging right scrolls left");
assert.equal(back.top, -11, "dragging down scrolls up");
assert.equal(p.x, 120, "steps from the last point");

console.log("calendarPan.check: ok");
