// The calendar's Re-upload through the real auth hook and route, with the
// database and queue stubbed: a posted platform becomes a new post queued now
// with the original untouched and its settings carried over; a double click
// queues one copy; a scheduled platform moves to now with its one job moved,
// not a second added; a failed one is re-queued like Retry; publishing, paused,
// missing files and lost accounts are refused with nothing queued; viewers,
// bots and other agencies get nothing.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const storage = await fs.mkdtemp(path.join(os.tmpdir(), "reupload-"));
process.env.STORAGE_DIR = storage;
delete process.env.DATABASE_URL;
await fs.mkdir(path.join(storage, "c1", "a1"), { recursive: true });
await fs.writeFile(path.join(storage, "c1", "a1", "video.mp4"), "video");

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { getPrisma } = await import("@toreroflow/db");
const { publishQueue } = await import("../posts/requeue");
const { postRoutes } = await import("./posts");

const hour = 3_600_000;
const tomorrow = new Date(Date.now() + 24 * hour);
const asset = { id: "a1", kind: "video", storageKey: "c1/a1/video.mp4", slideKeys: null, sourceDeletedAt: null };
const connected = { handle: "dud.rents_", status: "connected", deletedAt: null };
type Row = Record<string, any>;
const row = (id: string, status: string, extra: Row = {}): Row => ({
  id,
  postId: `p-${id}`,
  agencyId: "agencyA",
  socialAccountId: "ig1",
  platform: "instagram",
  status,
  caption: "Speeding deposit, explained",
  hashtags: ["dudrents"],
  scheduledAt: tomorrow,
  options: null,
  socialAccount: connected,
  post: { id: `p-${id}`, clientId: "c1", mediaAssetId: "a1", ideaId: "idea1", mediaAsset: asset, client: { pausedAt: null } },
  ...extra,
});
const targets: Row[] = [
  row("posted", "posted", {
    publishedAt: new Date(Date.now() - 2 * hour),
    options: {
      instagram: { trial: true, shareToFeed: false, collaborators: ["dudthecarguy"] },
      bot: "polly",
      instagramFeedPost: true,
      queueDismissedAt: "2026-12-01T00:00:00Z",
      quotaDeferrals: 1,
    },
  }),
  row("yt", "posted", {
    platform: "youtube",
    options: { youtubeTitle: "RS5", combined: true, youtube: { privacy: "public", abTest: { state: "done" }, enrichedAt: "x", enrichApplied: ["tags"] } },
  }),
  row("scheduled", "scheduled"),
  row("failed", "failed", { error: "boom", scheduledAt: new Date(Date.now() - hour), options: { queueDismissedAt: "x", bot: "polly" } }),
  row("publishing", "publishing"),
  row("racer", "scheduled"),
  row("swept", "posted", { post: { ...row("x", "posted").post, mediaAsset: { ...asset, sourceDeletedAt: new Date() } } }),
  row("nofile", "posted", { post: { ...row("x", "posted").post, mediaAsset: { ...asset, storageKey: "c1/a1/gone.mp4" } } }),
  row("noasset", "failed", { post: { ...row("x", "posted").post, mediaAssetId: null, mediaAsset: null } }),
  row("paused", "scheduled", { post: { ...row("x", "posted").post, client: { pausedAt: new Date() } } }),
  row("lost", "posted", { socialAccount: { ...connected, status: "needs_reconnect" } }),
  row("theirs", "posted", { agencyId: "agencyB" }),
];
const byId = (id: string) => targets.find((t) => t.id === id)!;
const before = JSON.stringify(byId("posted"));
const created: Row[] = [];
const postUpdates: Row[] = [];
const queue: Array<{ how: "reschedule" | "enqueue"; key: string; when: unknown; opts?: Row }> = [];

const prisma = getPrisma();
const stub = (name: string, value: unknown) => Object.defineProperty(prisma, name, { value });
const postTarget = {
  findFirst: async ({ where }: any) => {
    if (where.options) {
      // The double-click lookup: a live copy of this target.
      return created.find((c) => c.options.reuploadOf === where.options.equals && where.status.in.includes(c.status)) ?? null;
    }
    const t = targets.find((x) => x.id === where.id && x.agencyId === where.post.client.agencyId);
    if (!t) return null;
    const seen = structuredClone(t);
    // Starts publishing the instant after it is read.
    if (t.id === "racer") t.status = "publishing";
    return seen;
  },
  updateMany: async ({ where, data }: any) => {
    const hit = targets.filter((x) => x.id === where.id && x.status === where.status);
    for (const x of hit) Object.assign(x, data);
    return { count: hit.length };
  },
  update: async ({ where, data }: any) => Object.assign(byId(where.id), data),
};
stub("postTarget", postTarget);
stub("post", {
  create: async ({ data }: any) => {
    const t = { id: `copy${created.length + 1}`, postId: `newpost${created.length + 1}`, ...data.targets.create, post: data };
    created.push(t);
    return { id: t.postId, targets: [t] };
  },
  update: async ({ where, data }: any) => postUpdates.push({ id: where.id, ...data }),
});
// One transaction at a time, as the row lock makes it in Postgres.
let chain: Promise<unknown> = Promise.resolve();
stub("$transaction", (fn: (tx: unknown) => Promise<unknown>) => {
  const run = chain.then(() => fn({ $queryRaw: async () => [], postTarget, post: (prisma as any).post }));
  chain = run.catch(() => undefined);
  return run;
});
stub("user", { findFirst: async ({ where }: any) => (where.id === "viewer1" ? { id: "viewer1", role: "viewer" } : { id: where.id ?? "owner1", role: "owner" }) });
stub("botIdentity", { findUnique: async () => null });
publishQueue.reschedule = (async (_q: string, _d: unknown, key: string, when: Date) => {
  queue.push({ how: "reschedule", key, when });
}) as never;
publishQueue.enqueue = (async (_q: string, _d: unknown, opts: Row) => {
  queue.push({ how: "enqueue", key: opts.key, when: opts.startAfter, opts });
  return "job";
}) as never;

const app = Fastify();
await app.register(jwt, { secret: "reupload-check" });
await app.register(postRoutes);
const token = (extra: object = {}) => app.jwt.sign({ sub: "owner1", agencyId: "agencyA", ...extra });
const reupload = (id: string, t = token()) =>
  app.inject({ method: "POST", url: `/posts/targets/${id}/reupload`, headers: { authorization: `Bearer ${t}` } });
const near = (iso: string, msg: string) => assert.ok(Math.abs(new Date(iso).getTime() - Date.now()) < 5_000, msg);

// Posted: a new post with one target at the moment of the click, queued now.
let res = await reupload("posted");
assert.equal(res.statusCode, 201);
let body = res.json();
assert.equal(body.mode, "copied");
near(body.scheduledAt, "the copy is scheduled for now");
assert.equal(created.length, 1, "one copy");
const copy = created[0]!;
assert.equal(copy.status, "scheduled");
assert.equal(copy.socialAccountId, "ig1", "same account");
assert.equal(copy.platform, "instagram");
assert.equal(copy.caption, "Speeding deposit, explained", "same caption");
assert.deepEqual(copy.hashtags, ["dudrents"]);
assert.equal(copy.post.mediaAssetId, "a1", "same video");
assert.equal(copy.post.clientId, "c1");
assert.equal(copy.post.ideaId, "idea1");
assert.equal(copy.post.createdById, "owner1");
assert.deepEqual(
  copy.options,
  { instagram: { trial: true, shareToFeed: false, collaborators: ["dudthecarguy"] }, bot: "polly", reuploadOf: "posted" },
  "trial reel, share to feed, collaborators and bot carried over; the old upload's leftovers dropped",
);
assert.equal(JSON.stringify(byId("posted")), before, "the original posted record is untouched");
assert.deepEqual(queue.map((q) => [q.how, q.key]), [["enqueue", copy.id]], "the copy's own job, keyed on it");
assert.equal(queue[0]!.opts!.retryLimit, 3, "with the schedule route's retries");
near((queue[0]!.when as Date).toISOString(), "starting now");

// A second click while that copy is on its way queues nothing.
res = await reupload("posted");
assert.equal(res.statusCode, 409);
assert.match(res.json().detail, /already on its way/);
assert.equal(created.length, 1, "still one copy");
assert.equal(queue.length, 1, "still one job");
// Two clicks at once: one copy.
created.length = 0;
queue.length = 0;
const both = await Promise.all([reupload("posted"), reupload("posted")]);
assert.deepEqual(both.map((r) => r.statusCode).sort(), [201, 409], "two clicks at once, one goes");
assert.equal(created.length, 1, "one copy from two clicks");
assert.equal(queue.length, 1, "one job from two clicks");
// Once that copy has gone out, it can be re-uploaded again.
created[0]!.status = "posted";
assert.equal((await reupload("posted")).statusCode, 201, "a finished re-upload does not block the next");

// YouTube: the title and settings carry; the old video's test and Studio results do not.
res = await reupload("yt");
assert.equal(res.statusCode, 201);
assert.deepEqual(created.at(-1)!.options, { youtubeTitle: "RS5", youtube: { privacy: "public" }, reuploadOf: "yt" });

// Scheduled: moves to now, and its one delayed job moves with it.
queue.length = 0;
created.length = 0;
res = await reupload("scheduled");
assert.equal(res.statusCode, 200);
body = res.json();
assert.equal(body.mode, "moved");
assert.equal(body.id, "scheduled", "the same target, not a copy");
assert.equal(created.length, 0, "no new post");
near(byId("scheduled").scheduledAt.toISOString(), "its time is now");
assert.deepEqual(queue.map((q) => [q.how, q.key]), [["reschedule", "scheduled"]], "its job upserted on its own key, nothing added");
near((queue[0]!.when as Date).toISOString(), "the job runs now");
// A post that starts publishing mid-request is refused, not moved.
res = await reupload("racer");
assert.equal(res.statusCode, 409);
assert.equal(byId("racer").scheduledAt.getTime(), tomorrow.getTime(), "the racer kept its time");
assert.equal(queue.length, 1, "and nothing was queued for it");

// Failed: re-queued now, the same way Retry does it.
queue.length = 0;
res = await reupload("failed");
assert.equal(res.statusCode, 200);
assert.equal(res.json().mode, "requeued");
assert.equal(byId("failed").status, "scheduled");
assert.equal(byId("failed").error, null, "the old failure is cleared");
assert.deepEqual(byId("failed").options, { bot: "polly" }, "the dismissal does not survive");
near(byId("failed").scheduledAt.toISOString(), "its time is now");
assert.deepEqual(postUpdates.at(-1), { id: "p-failed", status: "scheduled" });
assert.deepEqual(queue.map((q) => [q.how, q.key]), [["reschedule", "failed"]]);
assert.equal(created.length, 0, "no new post for a failure");

// Refusals, with nothing queued.
queue.length = 0;
const refused = async (id: string, status: number, detail: RegExp) => {
  const r = await reupload(id);
  assert.equal(r.statusCode, status, `${id} is refused`);
  if (status === 409) assert.match(r.json().detail, detail);
};
await refused("publishing", 409, /uploading right now/);
await refused("swept", 409, /The video file for this post is no longer available, so it cannot be re-uploaded\./);
await refused("nofile", 409, /no longer available/);
await refused("noasset", 409, /no longer available/);
await refused("paused", 409, /paused/);
await refused("lost", 409, /@dud\.rents_ is not connected/);
await refused("theirs", 404, /./);
await refused("missing", 404, /./);
assert.equal(byId("publishing").status, "publishing");
assert.equal(byId("noasset").status, "failed", "a failure with no video stays failed");
assert.equal(byId("paused").scheduledAt.getTime(), tomorrow.getTime(), "a paused brand's post keeps its time");
assert.equal(queue.length, 0, "nothing queued for any refusal");
assert.equal(created.length, 0, "and no copy made");

// Viewers, bots and anonymous callers.
assert.equal((await reupload("posted", token({ sub: "viewer1", role: "viewer" }))).statusCode, 403, "viewers cannot");
assert.equal((await reupload("posted", token({ role: "bot", bot: "nova" }))).statusCode, 403, "bots cannot");
assert.equal((await app.inject({ method: "POST", url: "/posts/targets/posted/reupload" })).statusCode, 401, "no token");
assert.equal(created.length, 0, "none of them made a copy");

console.log("reupload.check: ok");
await app.close();
await fs.rm(storage, { recursive: true, force: true });
