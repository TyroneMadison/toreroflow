// Drive trial reels decide what posts to a client's Instagram with nobody
// watching, so every refusal path is pinned here.
import assert from "node:assert/strict";
import {
  decideDriveAction,
  driveAccountIds,
  driveFrameKey,
  driveRowThumb,
  needsDriveFrame,
  driveUsedToday,
  isDriveId,
  driveRunState,
  isDriveVideo,
  nextDriveSlot,
  pickDriveFiles,
  readDailyLimit,
  parseDriveLink,
  readDriveSource,
  safeFileName,
  type DriveFile,
} from "./drive";

/* ---- settings ---- */

// Daily limit: a whole number 1 to 50, anything else is no limit.
assert.equal(readDailyLimit(3), 3, "a whole number is kept");
assert.equal(readDailyLimit(50), 50, "the top of the range is kept");
for (const bad of [0, -1, 51, 2.5, "3", null, undefined, NaN]) assert.equal(readDailyLimit(bad), null, `${String(bad)} is no limit`);
assert.equal(readDriveSource({ dailyLimit: 4 }).dailyLimit, 4, "a stored limit reads back");
assert.equal(readDriveSource({ waiting: 7 }).waiting, 7, "the waiting count reads back");
assert.equal(readDriveSource({ waiting: -2 }).waiting, null, "a negative waiting count is dropped");

// Today's count: in-progress and the current mode's own results, on the business's day.
{
  const NY = "America/New_York";
  const now = new Date("2026-11-09T15:00:00Z"); // 10am in New York
  const at = (iso: string) => new Date(iso);
  const rows = [
    { status: "scheduled", createdAt: at("2026-11-09T13:00:00Z") }, // today, live post
    { status: "dryrun", createdAt: at("2026-11-09T13:30:00Z") }, // today, dry run
    { status: "downloaded", createdAt: at("2026-11-09T14:00:00Z") }, // today, in progress
    { status: "claimed", createdAt: at("2026-11-09T14:30:00Z") }, // today, in progress
    { status: "held", createdAt: at("2026-11-09T14:40:00Z") }, // today, never posted
    { status: "skipped", createdAt: at("2026-11-09T14:41:00Z") },
    { status: "failed", createdAt: at("2026-11-09T14:42:00Z") },
    // 11:30pm New York yesterday, already the 9th in UTC: yesterday's.
    { status: "scheduled", createdAt: at("2026-11-09T04:30:00Z") },
  ];
  assert.equal(driveUsedToday(rows, { now, timeZone: NY, mode: "live" }), 3, "live counts live posts and in-progress only");
  assert.equal(driveUsedToday(rows, { now, timeZone: NY, mode: "dryrun" }), 3, "a dry run counts dry runs and in-progress only");
  assert.equal(driveUsedToday(rows, { now, timeZone: "UTC", mode: "live" }), 4, "the day follows the timezone given");
  assert.equal(driveUsedToday([], { now, timeZone: NY, mode: "live" }), 0, "nothing today is zero");
}

const FOLDER = "1AbCdEfGhIjKlMnOpQ";
assert.deepEqual(readDriveSource(null), {
  on: false, link: "", folderId: "", socialAccountIds: [], graduation: "MANUAL", mode: "dryrun",
  linkedAt: null, dailyLimit: null, waiting: null, lastCheckAt: null, lastResult: null, lastOk: null,
}, "nothing stored reads as off, dry run, MANUAL, no limit");
assert.deepEqual(readDriveSource("junk"), readDriveSource(null), "a non-object never throws");
assert.deepEqual(readDriveSource([1]), readDriveSource(null), "an array is not settings");
const s = readDriveSource({
  on: true, link: "https://drive.google.com/drive/folders/" + FOLDER, folderId: FOLDER, socialAccountIds: ["acc1", "acc2"],
  graduation: "SS_PERFORMANCE", mode: "live", linkedAt: "2026-11-08T10:00:00Z", lastCheckAt: 5, lastResult: "ok",
});
assert.equal(s.on && s.mode === "live" && s.graduation === "SS_PERFORMANCE", true, "valid settings kept");
assert.equal(s.lastCheckAt, null, "a non-date lastCheckAt is dropped");
assert.equal(readDriveSource({ mode: "LIVE", graduation: "AUTO" }).mode, "dryrun", "only the exact word live goes live");
assert.equal(readDriveSource({ graduation: "AUTO" }).graduation, "MANUAL", "unknown graduation is MANUAL");
assert.equal(readDriveSource({ on: "true", folderId: FOLDER }).on, false, "on must be the boolean true");
assert.equal(readDriveSource({ on: true, folderId: "x' or '1'='1" }).on, false, "on needs a valid folder");
assert.equal(readDriveSource({ on: true, folderId: "x' or '1'='1" }).folderId, "", "a quoted folder id is dropped");
assert.equal(readDriveSource({ linkedAt: "soon" }).linkedAt, null, "an unreadable linkedAt is null");

// Accounts: saved settings from before the list read as a list of one.
assert.deepEqual(s.socialAccountIds, ["acc1", "acc2"], "the list is kept in order");
assert.deepEqual(readDriveSource({ socialAccountId: "acc1" }).socialAccountIds, ["acc1"], "a legacy single id becomes a list");
assert.equal("socialAccountId" in readDriveSource({ socialAccountId: "acc1" }), false, "the legacy field is not read back out");
assert.deepEqual(readDriveSource({ socialAccountId: "" }).socialAccountIds, [], "a legacy empty id is no account");
assert.deepEqual(readDriveSource({ socialAccountId: 7 }).socialAccountIds, [], "a legacy non-string is no account");
assert.deepEqual(
  readDriveSource({ socialAccountIds: ["acc2"], socialAccountId: "acc1" }).socialAccountIds,
  ["acc2"],
  "the list wins over a leftover legacy id",
);
assert.deepEqual(readDriveSource({ socialAccountIds: [], socialAccountId: "acc1" }).socialAccountIds, [], "an emptied list stays empty");
assert.deepEqual(readDriveSource({ socialAccountIds: "acc1" }).socialAccountIds, [], "a string is not a list");
assert.deepEqual(
  driveAccountIds(["a", " a ", "b", "", "  ", 3, null, "a", "c"]),
  ["a", "b", "c"],
  "trimmed, deduped in order, non-strings and blanks dropped",
);
assert.equal(driveAccountIds(Array.from({ length: 12 }, (_, i) => `acc${i}`)).length, 10, "at most 10 accounts");
assert.deepEqual(driveAccountIds({ 0: "a" }), [], "not an array, no accounts");

/* ---- ids and file types ---- */

assert.equal(isDriveId(FOLDER), true);
for (const bad of ["short", "abc'defghijk", "abc/defghijk", "abc defghijk", "a".repeat(129)]) {
  assert.equal(isDriveId(bad), false, `refused: ${bad}`);
}
assert.equal(isDriveVideo({ name: "a", mimeType: "video/quicktime" }), true, "mov by type");
assert.equal(isDriveVideo({ name: "CLIP.MOV", mimeType: "application/octet-stream" }), true, "mov by name");
assert.equal(isDriveVideo({ name: "a.mkv", mimeType: "video/x-matroska" }), false, "other videos left alone");
assert.equal(isDriveVideo({ name: "a.mp4.jpg", mimeType: "image/jpeg" }), false, "extension must be last");

/* ---- picking new files ---- */

const f = (id: string, name: string, createdTime: string | null, mimeType: string | null = "video/mp4"): DriveFile =>
  ({ id: id.padEnd(12, "x"), name, mimeType, size: 1, createdTime });
const files = [
  f("c", "c.mp4", "2026-11-08T12:00:00Z"),
  f("old", "old.mp4", "2026-11-08T09:59:59Z"),
  f("a", "a.mov", "2026-11-08T10:00:00Z", "video/quicktime"),
  f("b", "b.mp4", "2026-11-08T11:00:00Z"),
  f("b", "b.mp4", "2026-11-08T11:00:00Z"),
  f("seen", "seen.mp4", "2026-11-08T11:30:00Z"),
  f("doc", "notes.pdf", "2026-11-08T11:00:00Z", "application/pdf"),
  f("nodate", "nodate.mp4", null),
  { id: "bad'id'xxxxxx", name: "q.mp4", mimeType: "video/mp4", size: 1, createdTime: "2026-11-08T11:00:00Z" },
];
const ids = (xs: DriveFile[]) => xs.map((x) => x.id.replace(/x+$/, ""));
const picked = pickDriveFiles(files, { linkedAt: "2026-11-08T10:00:00Z", seenFileIds: ["seenxxxxxxxx"] });
assert.deepEqual(
  ids(picked),
  ["old", "a", "b", "c", "nodate"],
  "every video in the folder, the ones there before it was linked too, oldest first, deduped, undated last",
);
assert.equal("at" in picked[0]!, false, "no sort key leaks into the result");
assert.deepEqual(pickDriveFiles(files, { linkedAt: null, seenFileIds: [] }), [], "not linked yet posts nothing");
assert.deepEqual(
  ids(pickDriveFiles(files, { linkedAt: "2026-11-08T11:00:00Z", seenFileIds: new Set(["bxxxxxxxxxxx", "oldxxxxxxxxx"]) })),
  ["a", "seen", "c", "nodate"],
  "a Set works as seen",
);

/* ---- deciding ---- */

const ready = { status: "ready", format: "short_form", durationSec: 30, width: 1080, height: 1920, bytes: 50 * 1024 * 1024 };
const on = { on: true, socialAccountIds: ["acc1", "acc2"], mode: "dryrun" as const, linkedAt: "2026-11-08T10:00:00Z" };
const caption = "We take the ZR1X out for the first time.\n\n#zr1x #corvette";
const reasonOf = (a: ReturnType<typeof decideDriveAction>) => ("reason" in a ? a.reason : "");
const decide = (input: Omit<Parameters<typeof decideDriveAction>[0], "claimedAt"> & { claimedAt?: Date }) =>
  decideDriveAction({ claimedAt: new Date("2026-11-08T10:05:00Z"), ...input });

assert.deepEqual(decide({ asset: ready, caption, settings: on }), { kind: "post", mode: "dryrun" });
assert.deepEqual(decide({ asset: ready, caption, settings: { ...on, mode: "live" } }), { kind: "post", mode: "live" });
assert.deepEqual(
  decide({ asset: ready, caption, settings: on, claimedAt: new Date("2026-11-08T10:00:00Z") }),
  { kind: "post", mode: "dryrun" },
  "claimed the moment it was linked still posts",
);

// Stopped and started again: a video downloaded before still posts, oldest first.
assert.equal(
  decide({ asset: ready, caption, settings: { ...on, mode: "live" }, claimedAt: new Date("2026-11-08T09:59:59Z") }).kind,
  "post",
  "a video taken before the folder was last linked still posts",
);
assert.deepEqual(
  decide({ asset: ready, caption, settings: { ...on, on: false }, claimedAt: new Date(0) }),
  { kind: "wait" },
  "while off, an earlier video waits rather than being settled",
);

const failed = decide({ asset: { ...ready, status: "failed" }, caption, settings: on });
assert.equal(failed.kind, "fail", "a failed asset fails");
assert.match(reasonOf(failed), /fresh copy/);
for (const status of ["uploaded", "processing"]) {
  assert.deepEqual(decide({ asset: { ...ready, status }, caption, settings: on }), { kind: "wait" }, status);
}
assert.deepEqual(decide({ asset: ready, caption, settings: { ...on, on: false } }), { kind: "wait" }, "an off folder never posts");

const big = decide({ asset: { ...ready, bytes: 301 * 1024 * 1024 }, caption, settings: on });
assert.equal(big.kind, "skip", "over 300 MB is skipped");
assert.equal(
  reasonOf(big),
  "Instagram videos can be up to 15 minutes and 300 MB. This one is 301 MB. Re-export it at a lower bitrate, then add the new file to the Drive folder.",
);
const long = decide({ asset: { ...ready, durationSec: 16 * 60 }, caption, settings: on });
assert.equal(long.kind, "skip", "over 15 minutes is skipped");
assert.match(reasonOf(long), /16:00\. Trim it, then add the new file/);
assert.doesNotMatch(reasonOf(long), /untick/, "no schedule-screen wording");

const lf = decide({ asset: { ...ready, format: "long_form", width: 1920, height: 1080, durationSec: 600 }, caption, settings: on });
assert.equal(lf.kind, "hold", "long-form is held, never a plain trial reel");
assert.match(reasonOf(lf), /long-form/);
assert.equal(
  decide({ asset: { ...ready, format: null, width: 1920, height: 1080, durationSec: 600 }, caption, settings: on }).kind,
  "hold",
  "unset format falls back to the default format",
);
assert.equal(
  decide({ asset: { ...ready, format: null, durationSec: 600 }, caption, settings: on }).kind,
  "post",
  "a vertical video is short-form however long it runs",
);

const noAccount = decide({ asset: ready, caption, settings: { ...on, mode: "live", socialAccountIds: [] } });
assert.equal(noAccount.kind, "hold", "an empty account list holds, even live");
assert.match(reasonOf(noAccount), /No Instagram account is ticked/);
assert.deepEqual(decide({ asset: ready, caption, settings: { ...on, socialAccountIds: ["acc1"] } }), { kind: "post", mode: "dryrun" }, "one account posts");
for (const none of [null, "", "  \n "]) {
  const held = decide({ asset: ready, caption: none, settings: on });
  assert.equal(held.kind, "hold", `never an empty caption: ${JSON.stringify(none)}`);
  assert.match(reasonOf(held), /No speech/);
}
const tooLong = decide({ asset: ready, caption: "a".repeat(2201), settings: on });
assert.equal(tooLong.kind, "hold", "a caption Instagram refuses is held");
assert.match(reasonOf(tooLong), /2,201 characters/);

/* ---- Live slots: spread across the business day, ahead of now ---- */
{
  const NYZ = "America/New_York";
  const ny = (iso: string) => new Date(iso);
  // 2026-11-17 is EST (UTC-5). perDay 3 gives 11:00, 15:00, 19:00 New York.
  // Each time given is its own post unless written "postId@iso".
  const slot = (now: string, perDay: number, taken: string[] = []) =>
    nextDriveSlot({
      now: ny(now),
      timeZone: NYZ,
      perDay,
      taken: taken.map((t, i) => (t.includes("@") ? { postId: t.split("@")[0]!, at: ny(t.split("@")[1]!) } : { postId: `p${i}`, at: ny(t) })),
    }).toISOString();
  assert.equal(slot("2026-11-17T12:00:00Z", 3), "2026-11-17T16:00:00.000Z", "7 AM: the first slot, 11 AM, is over 2 hours out");
  assert.equal(slot("2026-11-17T19:30:00Z", 3), "2026-11-18T00:00:00.000Z", "2:30 PM: 3 PM is under 2 hours out, so 7 PM");
  assert.equal(slot("2026-11-17T12:00:00Z", 3, ["2026-11-17T16:00:00Z"]), "2026-11-17T20:00:00.000Z", "a held slot is skipped");
  assert.equal(
    slot("2026-11-17T12:00:00Z", 3, ["2026-11-17T16:00:00Z", "2026-11-17T20:00:00Z", "2026-11-17T14:07:00Z"]),
    "2026-11-18T16:00:00.000Z",
    "a full day (a dragged post counts too) rolls to the next day's first slot",
  );
  assert.equal(slot("2026-11-18T03:00:00Z", 1), "2026-11-18T20:00:00.000Z", "10 PM the night before: tomorrow's one slot, 3 PM");
  // DST: 2026-03-08 springs forward; 11 AM EDT is 15:00 UTC.
  assert.equal(slot("2026-03-08T08:00:00Z", 3), "2026-03-08T15:00:00.000Z", "the window follows the clock across DST");
  assert.equal(slot("2026-11-17T12:00:00Z", 0), slot("2026-11-17T12:00:00Z", 1), "under one a day reads as one");
  // Forward only: after the last video's time, even when an earlier slot is free (a raised limit, a removed post).
  assert.equal(
    nextDriveSlot({ now: ny("2026-11-17T12:00:00Z"), timeZone: NYZ, perDay: 3, taken: [], after: ny("2026-11-18T20:00:00Z") }).toISOString(),
    "2026-11-19T00:00:00.000Z",
    "the next video goes after the last one",
  );
  // One account's target dragged to another day: its time is still held, and the post counts on both days.
  assert.equal(
    slot("2026-11-17T12:00:00Z", 3, ["P@2026-11-18T16:00:00Z", "P@2026-11-17T16:00:00Z"]),
    "2026-11-17T20:00:00.000Z",
    "a target moved on its own still holds its time",
  );
  assert.equal(
    slot("2026-11-17T12:00:00Z", 2, ["P@2026-11-17T16:00:00Z", "P@2026-11-17T18:00:00Z", "Q@2026-11-17T22:00:00Z"]),
    "2026-11-18T17:00:00.000Z",
    "two posts today (one with targets at two times) fills a 2-a-day day; tomorrow's first is noon",
  );
}

/* ---- the status line ---- */
{
  const base = readDriveSource({ on: true, folderId: "1AbCdEfGhIjKlMnOpQ", mode: "live", linkedAt: "2026-11-17T08:00:00Z" });
  const at = (iso: string) => Date.parse(iso);
  assert.equal(driveRunState({ ...base, on: false }).tone, "off");
  assert.match(driveRunState(base, at("2026-11-17T08:01:00Z")).text, /^Starting\./, "never checked yet");
  const checked = { ...base, lastCheckAt: "2026-11-17T09:00:00Z", lastResult: "Nothing new.", lastOk: true };
  assert.match(driveRunState(checked, at("2026-11-17T09:02:00Z")).text, /^Running\. Last checked 2 min ago, next check in about 3 min/);
  assert.equal(driveRunState({ ...checked, lastOk: null }, at("2026-11-17T09:02:00Z")).tone, "ok", "an older worker reads as working");
  assert.equal(driveRunState(checked, at("2026-11-17T10:00:00Z")).tone, "bad", "an hour without a check: the worker may be stopped");
  const broken = { ...checked, lastOk: false, lastResult: "The key is bad." };
  assert.match(driveRunState(broken, at("2026-11-17T09:02:00Z")).text, /^Not working\. Last checked 2 min ago: The key is bad\./);
  for (const s of [base, checked, broken, { ...base, on: false }])
    assert.equal(/dry run|live/i.test(driveRunState(s, at("2026-11-17T09:02:00Z")).text), false, "never says dry run or live");
  assert.match(
    driveRunState({ ...checked, lastCheckAt: "2026-11-17T07:00:00Z" }, at("2026-11-17T08:20:00Z")).text,
    /^Starting/,
    "a check from before it was relinked does not count",
  );
  assert.equal(driveRunState(base, at("2026-11-17T10:00:00Z")).tone, "bad", "saved two hours ago and never checked: the worker may be stopped");
}

// Recent videos pictures: cover, then the Drive frame, then the upload's thumbnail; null draws the placeholder.
{
  const asset = { id: 'a1', clientId: 'c1', kind: 'video', status: 'ready', coverKey: null, thumbDeletedAt: null, updatedAt: new Date(5) };
  const none = { thumbKey: null };
  assert.deepEqual(driveRowThumb(none, asset), { key: 'c1/a1/thumb.jpg', version: null }, 'a ready upload draws its thumbnail');
  assert.deepEqual(driveRowThumb(none, { ...asset, coverKey: 'c1/a1/cover.jpg' }), { key: 'c1/a1/cover.jpg', version: 5 }, 'a picked cover wins, versioned');
  assert.deepEqual(driveRowThumb({ thumbKey: 'c1/drive-frames/f.jpg' }, { ...asset, coverKey: 'c1/a1/cover.jpg' })?.key, 'c1/a1/cover.jpg', 'the cover beats a Drive frame');
  assert.deepEqual(driveRowThumb({ thumbKey: 'c1/drive-frames/f.jpg' }, asset), { key: 'c1/drive-frames/f.jpg', version: null }, 'a Drive frame beats a missing thumb.jpg');
  assert.deepEqual(driveRowThumb({ thumbKey: 'c1/drive-frames/f.jpg' }, null)?.key, 'c1/drive-frames/f.jpg', 'a skipped file draws its Drive frame');
  assert.equal(driveRowThumb(none, null), null, 'nothing yet: placeholder');
  assert.equal(driveRowThumb({ thumbKey: '' }, null), null, 'Drive gave none: placeholder');
  assert.equal(driveRowThumb(none, { ...asset, status: 'processing' }), null, 'still processing: placeholder');
  assert.equal(driveRowThumb(none, { ...asset, kind: 'carousel' }), null, 'never thumb.jpg for a carousel');
  assert.equal(driveRowThumb(none, { ...asset, coverKey: 'k', thumbDeletedAt: new Date() }), null, 'swept images are never linked');
  assert.equal(driveRowThumb({ thumbKey: 'c1/drive-frames/f.jpg' }, { ...asset, thumbDeletedAt: new Date() })?.key, 'c1/drive-frames/f.jpg', 'swept upload falls back to the Drive frame');

  assert.equal(needsDriveFrame(none, null, false), true, 'skipped or failed download: ask Drive');
  assert.equal(needsDriveFrame({ thumbKey: '' }, null, false), false, 'Drive already said no');
  assert.equal(needsDriveFrame({ thumbKey: 'k' }, null, false), false, 'already has one');
  assert.equal(needsDriveFrame(none, asset, true), false, 'thumb.jpg is there');
  assert.equal(needsDriveFrame(none, asset, false), true, 'thumb.jpg went missing');
  assert.equal(needsDriveFrame(none, { ...asset, status: 'processing' }, false), false, 'the media job makes it soon');
  assert.equal(needsDriveFrame(none, { ...asset, status: 'failed' }, false), true, 'the media job failed');
  assert.equal(needsDriveFrame(none, { ...asset, coverKey: 'k' }, false), false, 'a cover is enough');
  assert.equal(needsDriveFrame(none, { ...asset, thumbDeletedAt: new Date() }, false), true, 'swept images: ask Drive');
  assert.equal(driveFrameKey('c1', 'f1aaaaaaaaaa'), 'c1/drive-frames/f1aaaaaaaaaa.jpg');
}

// Share links and file names.
assert.deepEqual(parseDriveLink("https://drive.google.com/file/d/1AbCdEfGhIjK_lm/view?usp=sharing"), { kind: "file", id: "1AbCdEfGhIjK_lm" }, "file link");
assert.deepEqual(parseDriveLink("https://drive.google.com/drive/u/0/folders/0BxYz123456789"), { kind: "folder", id: "0BxYz123456789" }, "folder link");
assert.deepEqual(parseDriveLink("https://drive.google.com/open?id=1AbCdEfGhIjK_lm"), { kind: "file", id: "1AbCdEfGhIjK_lm" }, "open link");
assert.deepEqual(parseDriveLink("https://evil.example/file/d/1AbCdEfGhIjK_lm"), null, "other hosts refused");
assert.deepEqual(safeFileName("../a/b:c.mp4"), "_a_b_c.mp4", "safe file name");

console.log("drive: all checks passed");
