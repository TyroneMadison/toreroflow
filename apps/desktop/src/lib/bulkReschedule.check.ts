import type { PostTargetInfo } from "./api";
import type { Platform } from "./platforms";
import type { PostStatus } from "./postStatus";
import { applyBulk, bulkPlan, localValue, skippedText, withSaved } from "./bulkReschedule";

/*
 * Runnable check: `pnpm --filter @toreroflow/desktop test`.
 *
 * "Change all dates" on a post's details card: one date (and maybe one time)
 * for every account. Date only keeps each account's own time, a time
 * overwrites them all, posted and in-flight accounts are skipped and named,
 * a past result is refused before anything saves, and Apply sends one
 * reschedule per account that moves, reporting any that fail.
 *
 * Pinned to New York so the daylight saving days are real wherever it runs
 * (US clocks go forward on March 14 2027 and back on November 7 2027).
 */
(globalThis as unknown as { process: { env: Record<string, string> } }).process.env.TZ = "America/New_York";

/** Local so the file stays part of the app's typecheck without pulling in node types. */
const assert = {
  equal(actual: unknown, expected: unknown, message: string) {
    if (actual !== expected) {
      throw new Error(`${message}\n  expected: ${String(expected)}\n  actual:   ${String(actual)}`);
    }
  },
  match(actual: string | null, re: RegExp, message: string) {
    if (actual === null || !re.test(actual)) throw new Error(`${message}\n  expected ${JSON.stringify(actual)} to match ${re}`);
  },
};

const at = (m: number, d: number, h: number, mi = 0) => new Date(2027, m - 1, d, h, mi).toISOString();
let n = 0;
const target = (platform: Platform, scheduledAt: string, status: PostStatus = "scheduled"): PostTargetInfo => ({
  id: `${platform}${++n}`,
  postId: "p",
  platform,
  status,
  scheduledAt,
  publishedAt: null,
  error: null,
  remotePostId: null,
  remoteUrl: null,
  caption: null,
  hashtags: [],
  youtubeTitle: null,
  mediaAssetId: "m",
  queueDismissed: false,
  assetName: "p",
  thumbUrl: null,
  assetKind: "video",
  slideCount: 0,
});

// Friday March 12 2027 (before the spring change), four accounts at four times.
const tt = target("tiktok", at(3, 12, 9));
const ig = target("instagram", at(3, 12, 12, 30));
const yt = target("youtube", at(3, 12, 17, 45));
const fb = target("facebook", at(3, 12, 20, 15));
const posted = target("youtube", at(3, 12, 8), "posted");
const publishing = target("snapchat", at(3, 12, 8, 30), "publishing");
const four = [tt, ig, yt, fb];
const now = new Date(2027, 2, 1, 8, 0);
const picker = (whens: Record<string, string> = {}) => (t: PostTargetInfo) => whens[t.id] ?? localValue(t.scheduledAt);
const clockOf = (v: string) => v.slice(11, 16);

// (b) Date only: every account gets the new date and keeps its own time.
{
  const plan = bulkPlan(four, picker(), "2027-03-16", "", now);
  assert.equal(plan.error, null, "a future date applies");
  assert.equal(plan.moves.length, 4, "every account moves");
  for (const m of plan.moves) {
    assert.equal(m.value.slice(0, 10), "2027-03-16", `${m.target.platform} gets the new date`);
    assert.equal(clockOf(m.value), clockOf(localValue(m.target.scheduledAt)), `${m.target.platform} keeps its own time`);
  }
  assert.equal(plan.moves.map((m) => clockOf(m.value)).join(" "), "09:00 12:30 17:45 20:15", "four different times survive");
}

// The time kept is the one the account's own picker shows, unsaved edit included.
{
  const plan = bulkPlan(four, picker({ [ig.id]: "2027-03-12T13:05" }), "2027-03-20", "", now);
  assert.equal(plan.moves.find((m) => m.target.id === ig.id)!.value, "2027-03-20T13:05", "instagram keeps the time typed in its picker");
}

// (c) Date and time: both overwrite on every account.
{
  const plan = bulkPlan(four, picker(), "2027-03-16", "18:00", now);
  assert.equal(plan.error, null, "a future date and time applies");
  assert.equal(plan.moves.map((m) => m.value).join(" "), Array(4).fill("2027-03-16T18:00").join(" "), "one date and time for all four");
}

// (d) Posted and in-flight accounts are skipped, named, and never dropped.
{
  const all = [tt, posted, ig, publishing, yt, fb];
  const plan = bulkPlan(all, picker(), "2027-03-16", "", now);
  assert.equal(plan.error, null, "locked accounts do not block the rest");
  assert.equal(plan.moves.length, 4, "the four scheduled accounts move");
  assert.equal(plan.skipped.map((s) => s.target.id).join(","), `${posted.id},${publishing.id}`, "the two locked ones are skipped");
  assert.equal(plan.moves.length + plan.skipped.length, all.length, "no account is dropped");
  assert.equal(skippedText(plan.skipped), "YouTube is posted, Snapchat is publishing", "the skip line says which and why");
  for (const status of ["failed", "reminded"] as const) {
    const p = bulkPlan([tt, target("instagram", at(3, 12, 9), status)], picker(), "2027-03-16", "", now);
    assert.equal(p.skipped.length, 1, `${status} is skipped, the same rule the server applies`);
  }
  const none = bulkPlan([posted, publishing], picker(), "2027-03-16", "", now);
  assert.match(none.error, /Nothing here can move/, "nothing movable says so");
  assert.equal(none.skipped.length, 2, "and still lists both");
}

// (d) Daylight saving: across both changes the wall-clock time holds.
{
  const plan = bulkPlan([tt], picker(), "2027-03-16", "", now);
  const iso = new Date(plan.moves[0]!.value).toISOString();
  assert.equal(tt.scheduledAt, "2027-03-12T14:00:00.000Z", "9:00 EST before");
  assert.equal(iso, "2027-03-16T13:00:00.000Z", "9:00 EDT after the spring change");
  assert.equal(localValue(iso), "2027-03-16T09:00", "still 9:00 on the wall");
  const fall = target("tiktok", at(11, 5, 9));
  const back = new Date(bulkPlan([fall], picker(), "2027-11-09", "", now).moves[0]!.value).toISOString();
  assert.equal(back, "2027-11-09T14:00:00.000Z", "9:00 EST after the fall change");
  const onTheDay = new Date(bulkPlan([fall], picker(), "2027-03-14", "", now).moves[0]!.value);
  assert.equal(`${onTheDay.getDate()} ${onTheDay.getHours()}:${onTheDay.getMinutes()}`, "14 9:0", "on the change day itself too");
}

// (d) The past is refused with the per-account rule, before anything saves.
{
  const past = bulkPlan(four, picker(), "2027-02-28", "", now);
  assert.match(past.error, /already passed/, "a past date is refused");
  assert.equal(past.moves.length, 0, "and nothing moves");
  const early = target("instagram", at(3, 12, 7));
  const today = bulkPlan([tt, early], picker(), "2027-03-01", "", now);
  assert.match(today.error, /^Instagram: That time has already passed/, "today is fine for 9:00 but not for 7:00, and says which account");
  assert.equal(bulkPlan([tt, early], picker(), "2027-03-01", "10:00", now).error, null, "a later time fixes it");
  assert.equal(bulkPlan(four, picker(), "", "", now).error, "Pick a date.", "a date is required");
  assert.equal(bulkPlan(four, picker(), "2027-03-16", "9am", now).error, "That is not a valid time.", "a time is HH:mm");
}

// (e) Apply: one reschedule per moving account with its new time; a refusal
// keeps the rest saved and comes back for a retry of just that account.
{
  const plan = bulkPlan([tt, posted, ig, yt, fb], picker(), "2027-03-16", "", now);
  const calls: Array<[string, string]> = [];
  let igDown = true;
  const patch = async (id: string, iso: string) => {
    calls.push([id, iso]);
    if (id === ig.id && igDown) throw new Error("Only scheduled posts can move.");
  };
  const first = await applyBulk(plan.moves, patch);
  assert.equal(calls.length, 4, "one PATCH per account that moves, none for the posted one");
  for (const m of plan.moves) {
    const call = calls.find((c) => c[0] === m.target.id);
    assert.equal(call?.[1], new Date(m.value).toISOString(), `${m.target.platform} saves its new time`);
  }
  assert.equal(first.saved.map((s) => s.target.id).join(","), `${tt.id},${yt.id},${fb.id}`, "the rest stay saved");
  assert.equal(first.failed.length, 1, "instagram failed");
  assert.equal(first.failed[0]!.message, "Only scheduled posts can move.", "with the server's reason");
  igDown = false;
  calls.length = 0;
  const retry = await applyBulk(first.failed, patch);
  assert.equal(calls.map((c) => c[0]).join(","), ig.id, "retry sends only the failed account");
  assert.equal(retry.saved.length, 1, "and it saves");

  // (a) The per-account pickers after a bulk apply: each starts at its new
  // time, clean, and moving one still moves only that one.
  const saved = Object.fromEntries([...first.saved, ...retry.saved].map((s) => [s.target.id, s.iso]));
  const card = withSaved([tt, posted, ig, yt, fb], saved);
  const whens: Record<string, string> = {};
  const dirty = () => card.filter((t) => t.status === "scheduled" && picker(whens)(t) !== localValue(t.scheduledAt));
  assert.equal(dirty().length, 0, "nothing is left unsaved after the bulk apply");
  assert.equal(localValue(card[2]!.scheduledAt), "2027-03-16T12:30", "instagram's picker shows its new date at its own time");
  assert.equal(card[1]!.scheduledAt, posted.scheduledAt, "the posted account is untouched");
  whens[yt.id] = "2027-03-16T19:00";
  assert.equal(dirty().map((t) => t.id).join(","), yt.id, "a per-account edit still moves only that account");
}

console.log("bulkReschedule: all checks passed");
