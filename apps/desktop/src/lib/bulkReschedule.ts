import { scheduleTimeError } from "@toreroflow/core";
import type { PostTargetInfo } from "./api";
import { PLATFORM_LABELS } from "./platforms";
import { canMove, POST_STATUS } from "./postStatus";

/*
 * "Change all dates" on a post's details card: one date, and optionally one
 * time, for every account the post goes to. The per-account pickers work in
 * local "YYYY-MM-DDTHH:mm" values, and so does this, so a date moved across a
 * daylight saving change keeps its wall-clock time (9:00 stays 9:00).
 */

const pad = (n: number) => n.toString().padStart(2, "0");

/** Local picker value ("YYYY-MM-DDTHH:mm") for a stored time, now when there is none. */
export function localValue(iso: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface BulkPlan {
  /** Accounts that move, each to its new local value. */
  moves: Array<{ target: PostTargetInfo; value: string }>;
  /** Accounts that stay put, with the status that keeps them there. */
  skipped: Array<{ target: PostTargetInfo; reason: string }>;
  /** Why nothing can be applied, or null. A plan with an error saves nothing. */
  error: string | null;
}

/**
 * Where every account lands. `date` is "YYYY-MM-DD"; `time` is "HH:mm" or
 * blank, and blank keeps each account's own time (`current` is what its own
 * picker shows). Only scheduled accounts move, the same rule the server
 * applies; the rest are skipped, never dropped. A result in the past refuses
 * the whole change, the same rule as the per-account picker, so it never
 * half lands.
 */
export function bulkPlan(
  targets: PostTargetInfo[],
  current: (t: PostTargetInfo) => string,
  date: string,
  time: string,
  now: Date = new Date(),
): BulkPlan {
  const skipped = targets
    .filter((t) => !canMove(t.status))
    .map((t) => ({ target: t, reason: POST_STATUS[t.status].label.toLowerCase() }));
  const fail = (error: string): BulkPlan => ({ moves: [], skipped, error });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail("Pick a date.");
  if (time && !/^\d{2}:\d{2}$/.test(time)) return fail("That is not a valid time.");
  const moves = targets
    .filter((t) => canMove(t.status))
    .map((t) => ({ target: t, value: `${date}T${time || current(t).slice(11, 16)}` }));
  if (moves.length === 0) return fail("Nothing here can move. Only scheduled posts can be rescheduled.");
  for (const m of moves) {
    const err = scheduleTimeError(new Date(m.value), now);
    if (err) return fail(`${PLATFORM_LABELS[m.target.platform]}: ${err}`);
  }
  return { moves, skipped, error: null };
}

/** "YouTube is posted, Facebook is publishing", for the skipped line. */
export function skippedText(skipped: BulkPlan["skipped"]): string {
  return skipped.map((s) => `${PLATFORM_LABELS[s.target.platform]} is ${s.reason}`).join(", ");
}

export interface BulkResult {
  saved: Array<{ target: PostTargetInfo; iso: string }>;
  failed: Array<{ target: PostTargetInfo; value: string; message: string }>;
}

/**
 * Saves every move through `patch` (the per-account reschedule, which also
 * re-keys that account's publish job), all at once. One refusal never undoes
 * the rest: what saved is reported as saved, and the failures come back with
 * their values so a retry sends exactly those again.
 */
export async function applyBulk(
  moves: BulkPlan["moves"],
  patch: (targetId: string, scheduledAt: string) => Promise<unknown>,
): Promise<BulkResult> {
  const out = await Promise.allSettled(
    moves.map(async (m) => {
      const iso = new Date(m.value).toISOString();
      await patch(m.target.id, iso);
      return iso;
    }),
  );
  const result: BulkResult = { saved: [], failed: [] };
  out.forEach((r, i) => {
    const m = moves[i]!;
    if (r.status === "fulfilled") result.saved.push({ target: m.target, iso: r.value });
    else result.failed.push({ ...m, message: r.reason instanceof Error ? r.reason.message : "could not save" });
  });
  return result;
}

/**
 * The card's accounts with what has been saved here laid over them, so each
 * per-account picker starts from its new time (not dirty, still editable)
 * before the calendar's reload reaches the open card.
 */
export function withSaved(targets: PostTargetInfo[], saved: Record<string, string>): PostTargetInfo[] {
  return targets.map((t) => (saved[t.id] ? { ...t, scheduledAt: saved[t.id]! } : t));
}
