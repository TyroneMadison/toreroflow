/**
 * Drag to move around the Week calendar. The right mouse button pans from
 * anywhere on it, cards included; the left pans only from empty calendar
 * space, since on a card it drags the post to a new day. Touch and pen are
 * left to the browser's own scrolling.
 */

/** Pixels a press may wobble and still count as a click. */
export const PAN_THRESHOLD = 5;

/** What the left button never pans from: cards, which drag to move a post, and anything clickable. */
export const LEFT_SKIP =
  '.ev, .ghost-ev, [draggable="true"], button, a, input, label, select, textarea, [role="button"], [role="checkbox"], [role="switch"]';

/** Anything with `closest`, so the rule runs without a DOM. */
interface Closest {
  closest(selector: string): unknown;
}

/** Whether a press starts a pan. The phone strip's days are buttons, but they are the calendar itself. */
export function startsPan(pointerType: string, button: number, target: Closest | null): boolean {
  if (pointerType !== "mouse" || !target) return false;
  if (button === 2) return true;
  return button === 0 && (!!target.closest(".mcal-day") || !target.closest(LEFT_SKIP));
}

export interface Pan {
  x: number;
  y: number;
  moved: boolean;
}

/**
 * The scroll for one pointer move: the pointer's step since the last move,
 * reversed, so the calendar follows the hand. Null while still inside the
 * click threshold. A step, not a total, so days loading on the front
 * mid-drag (which shift scrollLeft) do not throw the view.
 */
export function panStep(p: Pan, x: number, y: number): { left: number; top: number } | null {
  const dx = x - p.x;
  const dy = y - p.y;
  if (!p.moved && Math.hypot(dx, dy) < PAN_THRESHOLD) return null;
  p.moved = true;
  p.x = x;
  p.y = y;
  return { left: -dx, top: -dy };
}

/** The nearest ancestor that scrolls up and down: the page body on desktop, the main column on phones. */
export function scrollParentY(el: Element): Element | null {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY;
    if ((o === "auto" || o === "scroll") && n.scrollHeight > n.clientHeight) return n;
  }
  return document.scrollingElement;
}
