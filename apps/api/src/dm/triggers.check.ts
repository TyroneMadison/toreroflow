// Keyword triggers on TikTok, YouTube and X (J1), the API half,
// through the real auth hook and routes with Prisma and Zernio faked:
//  - Torerone only: every route the plugin registers answers 403 for another
//    brand (Dud Rents, Caleb), for owners and Polly alike;
//  - viewers and bots cannot write on Torerone either;
//  - rule creation per platform, wrong-platform links blocked, a scheduled
//    video waits, a previous video binds at once, nothing is ever created at
//    Zernio (the worker answers comments), the dry run, and the
//    old routes never see these.
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 4).toString("base64");
process.env.JWT_SECRET = "triggers-check-secret";

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { getPrisma } = await import("@toreroflow/db");
const { env } = await import("../env");
const { setZernio } = await import("./service");
const { triggerRoutes } = await import("../routes/triggers");

type Row = Record<string, any>;
let n = 0;
const nid = (p: string) => `${p}${++n}`;
const CLIENTS: Row[] = [
  { id: "c-tor", agencyId: "A", name: "Torerone", providerProfileId: "prof-t", deletedAt: null },
  { id: "c-dud", agencyId: "A", name: "Dud Rents", providerProfileId: "prof-d", deletedAt: null },
  { id: "c-cal", agencyId: "A", name: "Caleb", providerProfileId: "prof-c", deletedAt: null },
];
const SOCIALS: Row[] = [
  { id: "sa-ig", clientId: "c-tor", platform: "instagram", handle: "tore.rone", status: "connected", providerAccountId: "z-ig", dmAccount: null },
  { id: "sa-tt", clientId: "c-tor", platform: "tiktok", handle: "torerone", status: "connected", providerAccountId: "z-tt", dmAccount: null },
  { id: "sa-yt", clientId: "c-tor", platform: "youtube", handle: "torerone", status: "connected", providerAccountId: "z-yt", dmAccount: null },
  { id: "sa-x", clientId: "c-tor", platform: "x", handle: "torerone", status: "connected", providerAccountId: "z-x", dmAccount: null },
  { id: "sa-dtt", clientId: "c-dud", platform: "tiktok", handle: "dudrents", status: "connected", providerAccountId: "z-dtt", dmAccount: null },
];
const POSTS: Row[] = [
  { id: "p-prev", clientId: "c-tor", deletedAt: null, status: "posted", createdAt: new Date(), mediaAsset: { id: "m1", draftCopy: { title: "Old guide" }, originalName: "a.mp4", coverKey: null, thumbDeletedAt: null } },
  { id: "p-next", clientId: "c-tor", deletedAt: null, status: "scheduled", createdAt: new Date(), mediaAsset: { id: "m2", draftCopy: { title: "New guide" }, originalName: "b.mp4", coverKey: null, thumbDeletedAt: null } },
  // L1: a video up on YouTube, for the reply variants and safety settings.
  { id: "p-yt", clientId: "c-tor", deletedAt: null, status: "posted", createdAt: new Date(), mediaAsset: { id: "m3", draftCopy: { title: "Link video" }, originalName: "c.mp4", coverKey: null, thumbDeletedAt: null } },
];
const TARGETS: Row[] = [
  { id: "t1", postId: "p-prev", socialAccountId: "sa-tt", platform: "tiktok", status: "posted", scheduledAt: new Date("2026-11-20T15:00:00Z"), publishedAt: new Date("2026-11-20T15:01:00Z"), platformPostId: "7440", remoteUrl: "https://www.tiktok.com/@torerone/video/7440", remotePostId: "zp1", error: null },
  { id: "t2", postId: "p-next", socialAccountId: "sa-tt", platform: "tiktok", status: "scheduled", scheduledAt: new Date(Date.now() + 3 * 86_400_000), publishedAt: null, platformPostId: null, remoteUrl: null, remotePostId: null, error: null },
  { id: "t4", postId: "p-yt", socialAccountId: "sa-yt", platform: "youtube", status: "posted", scheduledAt: new Date("2026-11-25T15:00:00Z"), publishedAt: new Date("2026-11-25T15:01:00Z"), platformPostId: "ytv1", remoteUrl: "https://youtu.be/ytv1", remotePostId: "zp4", error: null },
  { id: "t3", postId: "p-next", socialAccountId: "sa-ig", platform: "instagram", status: "scheduled", scheduledAt: new Date(Date.now() + 3 * 86_400_000), publishedAt: null, platformPostId: null, remoteUrl: null, remotePostId: null, error: null },
];
let automations: Row[] = [];
const ROW = { status: "draft", folder: null, published: null, publishedAt: null, testCode: null, testCodeExpiresAt: null, lastTestAt: null, runCount: 0, sentCount: 0, failedCount: 0, clickCount: 0, lastRunAt: null, deletedAt: null, linkedPostId: null, bindStatus: null, boundPostId: null, boundUrl: null, bindError: null, providerAutomationId: null, keywords: [], matchMode: "contains", excludeKeywords: [], scope: "all", postIds: [], steps: [], publicReplyOn: false, publicReplies: [], oncePerContact: true, followersOnly: false, trackLinks: false, alsoDmKeyword: false, replyIfDmFails: false, appendFormLink: true };
const apply = (row: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in v ? (row[k] ?? 0) + v.increment : v;
  row.updatedAt = new Date();
  return row;
};
const inList = (v: unknown, cond: any) => cond === undefined || (cond && typeof cond === "object" && "in" in cond ? cond.in.includes(v) : cond === v);

const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("botIdentity", { findUnique: async () => null });
fake("user", { findFirst: async ({ where }: Row) => ({ id: where.id, agencyId: "A", role: "owner" }), findUnique: async () => null });
fake("client", {
  findFirst: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id && c.agencyId === where.agencyId && !c.deletedAt) ?? null,
  findUniqueOrThrow: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id)!,
});
fake("socialAccount", {
  findMany: async ({ where }: Row) => SOCIALS.filter((s) => s.clientId === where.clientId && inList(s.platform, where.platform)),
  findUnique: async ({ where }: Row) => SOCIALS.find((s) => s.id === where.id) ?? null,
});
const withRels = (r: Row) => {
  const post = POSTS.find((p) => p.id === r.linkedPostId);
  return { ...r, client: CLIENTS.find((c) => c.id === r.clientId), socialAccount: SOCIALS.find((s) => s.id === r.socialAccountId), linkedPost: post ? { deletedAt: post.deletedAt, targets: TARGETS.filter((t) => t.postId === post.id) } : null };
};
fake("dmAutomation", {
  findFirst: async ({ where }: Row) => automations.find((a) => a.id === where.id && a.clientId === where.clientId && inList(a.platform, where.platform)) ?? null,
  findUnique: async ({ where }: Row) => {
    const a = automations.find((x) => x.id === where.id);
    return a ? withRels(a) : null;
  },
  findMany: async ({ where }: Row) =>
    where.bindStatus
      ? automations.filter((x) => x.bindStatus === where.bindStatus && !x.deletedAt).map((x) => ({ id: x.id, client: { name: CLIENTS.find((c) => c.id === x.clientId)!.name } }))
      : automations.filter((a) => a.clientId === where.clientId && inList(a.platform, where.platform) && (typeof where.linkedPostId === "string" ? a.linkedPostId === where.linkedPostId : where.linkedPostId ? a.linkedPostId != null : true) && (where.deletedAt === null ? !a.deletedAt : where.deletedAt ? !!a.deletedAt : true)),
  create: async ({ data }: Row) => {
    const row = { id: nid("au"), ...ROW, createdAt: new Date(), updatedAt: new Date(), ...data };
    automations.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => apply(automations.find((a) => a.id === where.id)!, data),
  delete: async ({ where }: Row) => void (automations = automations.filter((a) => a.id !== where.id)),
});
const postView = (p: Row, sel?: Row) => ({ ...p, targets: TARGETS.filter((t) => t.postId === p.id && (!sel?.targets?.where || t.socialAccountId === sel.targets.where.socialAccountId)).map((t) => ({ ...t, socialAccount: SOCIALS.find((s) => s.id === t.socialAccountId) })) });
fake("post", {
  findUnique: async ({ where, select }: Row) => {
    const p = POSTS.find((x) => x.id === where.id);
    return p ? postView(p, select) : null;
  },
  findFirst: async ({ where }: Row) => {
    const p = POSTS.find((x) => x.id === where.id && x.clientId === where.clientId && !x.deletedAt);
    return p ? postView(p) : null;
  },
  findMany: async ({ where }: Row) => POSTS.filter((p) => p.clientId === where.clientId && !p.deletedAt).map((p) => postView(p)),
});
fake("postTarget", { update: async ({ where, data }: Row) => apply(TARGETS.find((t) => t.id === where.id)!, data) });
// K1's landing pages: none for these videos (the form link stays empty).
fake("landingPage", { findFirst: async () => null, findMany: async () => [] });
// L1: reply runs, landing visits, the quota day and the channels' caps.
let RUNS: Row[] = [];
let QUOTA: Row | null = null;
const DMACCOUNTS: Row[] = [];
fake("dmAutomationRun", {
  findMany: async ({ where }: Row) => RUNS.filter((r) => !where.automationId?.in || where.automationId.in.includes(r.automationId)),
  findFirst: async () => null,
  count: async () => 0,
});
fake("landingVisit", { findMany: async () => [] });
fake("youTubeQuotaDay", { findUnique: async () => QUOTA });
fake("dmAccount", {
  upsert: async ({ where, create, update }: Row) => {
    let a = DMACCOUNTS.find((x) => x.socialAccountId === where.socialAccountId);
    if (!a) {
      a = { id: nid("dma"), ...create } as Row;
      DMACCOUNTS.push(a);
    } else Object.assign(a, update);
    const s = SOCIALS.find((x) => x.id === where.socialAccountId)!;
    s.dmAccount = { id: a.id, automationsPausedAt: null, transport: "zernio", status: "active", replyHourlyCap: a.replyHourlyCap };
    return a;
  },
});

// ---- Zernio, faked ----
const zcalls: Row[] = [];
setZernio({
  listCommentAutomations: async () => [],
  createCommentAutomation: async (input: Row) => (zcalls.push({ fn: "create", ...input }), { id: nid("za") }),
  deleteCommentAutomation: async (id: string) => void zcalls.push({ fn: "delete", id }),
  updateCommentAutomation: async (id: string) => (zcalls.push({ fn: "update", id }), {}),
  postStatus: async () => ({ status: "published", platforms: [] }),
} as never);

// ---- the app ----
const app = Fastify();
await app.register(jwt, { secret: env.JWT_SECRET });
const { ZodError } = await import("zod");
app.setErrorHandler((e, _req, reply) => reply.status(e instanceof ZodError ? 400 : 500).send({ error: e instanceof Error ? e.message : "failed" }));
const routes: Array<{ method: string; url: string }> = [];
app.addHook("onRoute", (r) => {
  for (const method of [r.method].flat()) if (method !== "HEAD") routes.push({ method: String(method), url: r.url });
});
await app.register(triggerRoutes);
await app.ready();
const sign = (claims: Row) => `Bearer ${app.jwt.sign({ sub: "u1", agencyId: "A", ...claims } as never)}`;
const OWNER = sign({});
const VIEWER = sign({ role: "viewer" });
const POLLY = sign({ role: "bot", bot: "polly" });
const call = (method: string, url: string, auth = OWNER, payload?: unknown) => app.inject({ method: method as "GET", url, payload: payload as string, headers: { authorization: auth } });

// ---------------------------------------------------------------------------
// 1. Torerone only: every route, another brand, any caller: 403
// ---------------------------------------------------------------------------
assert.ok(routes.length >= 13, `the plugin registers its routes (${routes.length})`);
automations.push({ id: "au-dud", ...ROW, clientId: "c-dud", socialAccountId: "sa-dtt", platform: "tiktok", delivery: "reply", name: "Dud rule", createdAt: new Date(), updatedAt: new Date() });
for (const brand of ["c-dud", "c-cal"]) {
  for (const r of routes) {
    const url = r.url.replace(":id", brand).replace(":aid", "au-dud");
    for (const auth of [OWNER, POLLY]) {
      const res = await call(r.method, url, auth, r.method === "GET" || r.method === "DELETE" ? undefined : { text: "x", postId: null, status: "paused", socialAccountId: "sa-dtt", template: "comment_link" });
      assert.equal(res.statusCode, 403, `${r.method} ${url} must be 403 for ${brand}, got ${res.statusCode}`);
      assert.equal(res.json().reason, "torerone_only");
    }
  }
}
assert.equal((await call("GET", "/clients/c-nope/triggers")).statusCode, 404, "a brand outside the agency is 404");
assert.equal(automations.find((a) => a.id === "au-dud")!.status, "draft", "nothing changed on Dud Rents");

// ---------------------------------------------------------------------------
// 2. On Torerone: viewers and bots read, never write
// ---------------------------------------------------------------------------
assert.equal((await call("GET", "/clients/c-tor/triggers", VIEWER)).statusCode, 200);
assert.equal((await call("POST", "/clients/c-tor/triggers", VIEWER, { socialAccountId: "sa-tt", template: "comment_link" })).statusCode, 403);
assert.equal((await call("POST", "/clients/c-tor/triggers", POLLY, { socialAccountId: "sa-tt", template: "comment_link" })).statusCode, 403);

// ---------------------------------------------------------------------------
// 3. Rules per platform
// ---------------------------------------------------------------------------
const list = (await call("GET", "/clients/c-tor/triggers")).json();
assert.deepEqual(list.accounts.map((a: Row) => a.platform).sort(), ["tiktok", "x", "youtube"]);
assert.deepEqual(list.missing, [], "TikTok, YouTube and X are connected");
assert.equal(list.accounts.some((a: Row) => a.platform === "linkedin"), false, "no LinkedIn keyword replies");
assert.equal(list.accounts.find((a: Row) => a.platform === "youtube").deliveryLabel, "Posts a public reply");
assert.equal((await call("POST", "/clients/c-tor/triggers", OWNER, { socialAccountId: "sa-ig", template: "comment_link" })).statusCode, 400, "Instagram rules stay in Automations");

const mk = async (socialAccountId: string, extra: Row = {}) => {
  const res = await call("POST", "/clients/c-tor/triggers", OWNER, { socialAccountId, template: "comment_link", ...extra });
  assert.equal(res.statusCode, 201, res.body);
  return res.json();
};
const tt = await mk("sa-tt");
assert.equal(tt.automation.platform, "tiktok");
assert.equal(tt.automation.delivery, "reply");
assert.ok(tt.problems.includes("Write the reply."));
const yt = await mk("sa-yt");
assert.equal(yt.automation.delivery, "reply");
const xr = await mk("sa-x");
assert.equal(xr.automation.delivery, "dm");
assert.equal(xr.automation.config.replyIfDmFails, true, "X falls back to a public reply by default");

// Wrong platform: the YouTube rule cannot link a video that only goes to TikTok and Instagram.
const wrong = await call("PUT", `/clients/c-tor/triggers/${yt.automation.id}/link`, OWNER, { postId: "p-next" });
assert.equal(wrong.statusCode, 400);
assert.match(wrong.json().error, /^This video is not scheduled to YouTube on @torerone\./);
assert.equal(automations.find((a) => a.id === yt.automation.id)!.linkedPostId, null);

// A scheduled video: waiting for publish, and publishing creates nothing at Zernio yet.
const ttId = tt.automation.id;
await call("PATCH", `/clients/c-tor/triggers/${ttId}`, OWNER, { keywords: ["GUIDE"], steps: [{ type: "message", text: "Here is {video_title}: {video_link}", button: null }] });
const waitLink = await call("PUT", `/clients/c-tor/triggers/${ttId}/link`, OWNER, { postId: "p-next" });
assert.equal(waitLink.statusCode, 200, waitLink.body);
assert.equal(waitLink.json().link.bindStatus, "waiting");
assert.equal(waitLink.json().formLinkNote, "Landing page not created yet", "no landing page: no link, never a made-up one");
assert.equal(waitLink.json().formLink, null);
const pubWait = await call("POST", `/clients/c-tor/triggers/${ttId}/publish`);
assert.equal(pubWait.statusCode, 200, pubWait.body);
assert.equal(pubWait.json().automation.status, "live");
assert.match(pubWait.json().automation.waiting, /^Waiting for publish/);
assert.equal(zcalls.length, 0, "nothing at Zernio: the worker answers comments");

// Test it on a waiting rule: no match, says why.
const tw = (await call("POST", `/clients/c-tor/triggers/${ttId}/test`, OWNER, { text: "GUIDE please", postId: null })).json();
assert.equal(tw.matched, false);
assert.equal(tw.reason, "the linked video is not published yet");

// A previous video binds at once; the worker reads that post's comments from now on.
const prev = await call("PUT", `/clients/c-tor/triggers/${ttId}/link`, OWNER, { postId: "p-prev" });
assert.equal(prev.json().link.bindStatus, "bound");
assert.equal(prev.json().link.boundPostId, "7440");
assert.equal(prev.json().automation.waiting, null, "live and bound: answering");

// Test it: the matched video and the exact reply, nothing sent.
const before = zcalls.length;
const t1 = (await call("POST", `/clients/c-tor/triggers/${ttId}/test`, OWNER, { text: "can I get the guide" })).json();
assert.equal(t1.matched, true);
assert.equal(t1.delivery, "reply");
assert.equal(t1.video.title, "Old guide");
assert.equal(t1.wouldSend.text, "Here is Old guide: https://www.tiktok.com/@torerone/video/7440");
assert.equal(zcalls.length, before, "the test sends nothing");

// Off and on again: the worker stops and starts; nothing at Zernio.
assert.equal((await call("POST", `/clients/c-tor/triggers/${ttId}/status`, OWNER, { status: "paused" })).json().automation.status, "paused");
assert.equal((await call("POST", `/clients/c-tor/triggers/${ttId}/status`, OWNER, { status: "live" })).json().automation.status, "live");

// X: published for the worker (no Zernio automation; Zernio refuses X ones).
await call("PATCH", `/clients/c-tor/triggers/${xr.automation.id}`, OWNER, { keywords: ["GUIDE"], steps: [{ type: "message", text: "Hi {first_name}", button: null }] });
const xpub = await call("POST", `/clients/c-tor/triggers/${xr.automation.id}/publish`);
assert.equal(xpub.statusCode, 200, xpub.body);
assert.equal(zcalls.length, 0, "publishing creates nothing at Zernio");
const xt = (await call("POST", `/clients/c-tor/triggers/${xr.automation.id}/test`, OWNER, { text: "GUIDE" })).json();
assert.equal(xt.wouldSend.text, "Hi Jordan");
assert.ok(xt.wouldSend.fallback);

// Incomplete rules do not publish.
const ytPub = await call("POST", `/clients/c-tor/triggers/${yt.automation.id}/publish`);
assert.equal(ytPub.statusCode, 400);
assert.equal(ytPub.json().reason, "incomplete");

// An Instagram rule (F4) can be linked here, and stays out of the trigger list.
automations.push({ id: "au-ig", ...ROW, clientId: "c-tor", socialAccountId: "sa-ig", platform: "instagram", delivery: "dm", name: "IG rule", trigger: "comment", createdAt: new Date(), updatedAt: new Date() });
const ig = await call("PUT", "/clients/c-tor/triggers/au-ig/link", OWNER, { postId: "p-next" });
assert.equal(ig.statusCode, 200, ig.body);
assert.equal(ig.json().link.bindStatus, "waiting");
const after = (await call("GET", "/clients/c-tor/triggers")).json();
assert.equal(after.rules.some((r: Row) => r.id === "au-ig"), false);
assert.equal(after.links["au-ig"].title, "New guide");
assert.equal((await call("GET", "/clients/c-tor/triggers/au-ig")).statusCode, 404, "Instagram rules are edited in Automations");

// The per-video entry (approved mockup): one keyword and message, switched on per platform.
const e0 = (await call("GET", "/clients/c-tor/triggers/video/p-next")).json();
assert.equal(e0.title, "New guide");
assert.deepEqual(e0.platforms.map((p: Row) => [p.platform, p.label, p.available]), [
  ["instagram", "Instagram DM", true],
  ["tiktok", "TikTok public reply", true],
  ["youtube", "YouTube public reply", false],
  ["x", "X DM (any X post)", true],
]);
assert.match(e0.platforms.find((p: Row) => p.platform === "youtube").reason, /not scheduled to YouTube/);
assert.match(e0.platforms.find((p: Row) => p.platform === "x").reason, /any of your X posts/);
assert.equal(e0.formLinkNote, "Landing page not created yet");
const bad = await call("PUT", "/clients/c-tor/triggers/video/p-next", OWNER, { keyword: "SYSTEM", message: "Here it is", appendFormLink: true, platforms: ["youtube"] });
assert.equal(bad.statusCode, 400, "a platform the video does not go to cannot switch on");
assert.equal((await call("PUT", "/clients/c-tor/triggers/video/p-next", OWNER, { keyword: "SYSTEM", message: "Grab it: {form_link}", appendFormLink: true, platforms: ["tiktok"] })).statusCode, 400, "{form_link} needs a landing page");
assert.equal((await call("PUT", "/clients/c-tor/triggers/video/p-next", VIEWER, { keyword: "SYSTEM", message: "x", appendFormLink: true, platforms: [] })).statusCode, 403);
const n0 = automations.length;
const saved = await call("PUT", "/clients/c-tor/triggers/video/p-next", OWNER, { keyword: "SYSTEM", message: "Here is the guide from {video_title}", appendFormLink: true, platforms: ["instagram", "tiktok", "x"] });
assert.equal(saved.statusCode, 200, saved.body);
const sv = saved.json();
assert.equal(sv.keyword, "SYSTEM");
assert.deepEqual(sv.platforms.filter((p: Row) => p.on).map((p: Row) => p.platform), ["instagram", "tiktok", "x"]);
const made = automations.slice(n0);
assert.deepEqual(made.map((r) => r.platform).sort(), ["tiktok", "x"], "one rule per platform; the Instagram rule already linked to this video is reused");
const igRule = automations.find((r) => r.id === "au-ig")!;
assert.equal(igRule.status, "live");
made.push(igRule);
assert.ok(made.every((r) => r.linkedPostId === "p-next" && r.status === "live" && r.keywords[0] === "SYSTEM"));
assert.equal(made.find((r) => r.platform === "tiktok")!.bindStatus, "waiting", "scheduled: waits for publish");
assert.equal(made.find((r) => r.platform === "x")!.bindStatus, null, "X answers any X post");
assert.equal(made.find((r) => r.platform === "instagram")!.delivery, "dm");
assert.equal(zcalls.length, 0);
const tr = (await call("POST", "/clients/c-tor/triggers/video/p-next/test", OWNER, { text: "SYSTEM please", keyword: "SYSTEM", message: "Here is the guide from {video_title}", appendFormLink: true, platforms: ["tiktok", "x"] })).json();
assert.equal(tr.results.find((r: Row) => r.platform === "x").wouldSend.text, "Here is the guide from New guide");
assert.equal(tr.results.find((r: Row) => r.platform === "tiktok").reason, "the linked video is not published yet");
const off = await call("PUT", "/clients/c-tor/triggers/video/p-next", OWNER, { keyword: "SYSTEM", message: "Here is the guide from {video_title}", appendFormLink: true, platforms: ["tiktok"] });
assert.deepEqual(off.json().platforms.filter((p: Row) => p.on).map((p: Row) => p.platform), ["tiktok"]);
assert.equal(made.find((r) => r.platform === "x")!.status, "paused", "switched off: the rule is turned off, kept");

// The picker: calendar posts in the calendar card's shape, sorted into tabs.
const vids = (await call("GET", "/clients/c-tor/triggers/videos?accountId=sa-tt")).json().videos;
assert.deepEqual(vids.map((v: Row) => [v.postId, v.tab]).sort(), [["p-next", "upcoming"], ["p-prev", "previous"], ["p-yt", "previous"]]);
const v0 = vids.find((v: Row) => v.postId === "p-next");
assert.equal(v0.title, "New guide");
assert.ok(v0.targets.every((t: Row) => "assetName" in t && "thumbUrl" in t && "status" in t), "calendar card fields");
assert.equal(v0.targets.find((t: Row) => t.platform === "instagram").linkable, false);
assert.equal(v0.landingSlug, null);

// ---------------------------------------------------------------------------
// L1 reply safety
// ---------------------------------------------------------------------------
// The quota meter: Google's default 10,000 units, 50 per reply, resets at midnight Pacific.
const q0 = (await call("GET", "/clients/c-tor/triggers/quota", VIEWER)).json();
assert.equal(q0.budget, 10000);
assert.equal(q0.repliesLeft, 200);
assert.equal(q0.line, "200 replies left today, resets at midnight Pacific");
assert.equal(q0.hasYouTube, true);
QUOTA = { day: q0.day, units: 9990, replies: 199 };
const q1 = (await call("GET", "/clients/c-tor/triggers/quota")).json();
assert.equal(q1.repliesLeft, 0);
assert.equal(q1.canReply, false);

// Each channel's per-hour cap: operator only, the new platforms only, 1 to 200.
assert.equal((await call("PUT", "/clients/c-tor/triggers/accounts/sa-yt", VIEWER, { hourlyCap: 12 })).statusCode, 403);
assert.equal((await call("PUT", "/clients/c-tor/triggers/accounts/sa-yt", POLLY, { hourlyCap: 12 })).statusCode, 403);
assert.equal((await call("PUT", "/clients/c-tor/triggers/accounts/sa-yt", OWNER, { hourlyCap: 0 })).statusCode, 400);
assert.equal((await call("PUT", "/clients/c-tor/triggers/accounts/sa-ig", OWNER, { hourlyCap: 12 })).statusCode, 404, "Instagram keeps its own budget");
const cap = await call("PUT", "/clients/c-tor/triggers/accounts/sa-yt", OWNER, { hourlyCap: 12 });
assert.equal(cap.statusCode, 200, cap.body);
assert.equal(cap.json().hourlyCap, 12);

// YouTube only: no DM box (item 9), the variants are required (item 1).
const ytE = (await call("GET", "/clients/c-tor/triggers/video/p-yt")).json();
assert.equal(ytE.platforms.find((p: Row) => p.platform === "youtube").hourlyCap, 12);
assert.equal(ytE.platforms.find((p: Row) => p.platform === "instagram").hourlyCap, null);
assert.deepEqual(ytE.safety, { extraKeywords: [], excludeWords: [], delayMinSec: 20, delayMaxSec: 90, autoPauseAfter: 5 }, "safe defaults");
const noVar = await call("PUT", "/clients/c-tor/triggers/video/p-yt", OWNER, { keyword: "LINK", message: "", replies: [], appendFormLink: true, platforms: ["youtube"] });
assert.equal(noVar.statusCode, 400);
assert.ok(noVar.json().problems.includes("Add at least one public reply."));
const backwards = await call("PUT", "/clients/c-tor/triggers/video/p-yt", OWNER, { keyword: "LINK", replies: ["a"], delayMinSec: 90, delayMaxSec: 20, platforms: ["youtube"] });
assert.equal(backwards.statusCode, 400, "the shortest wait cannot be longer than the longest");
const VARS = ["Here you go {commenter_name}", "Sent, {first_name}! {keyword}", "All yours: {video_title}"];
const ytSave = await call("PUT", "/clients/c-tor/triggers/video/p-yt", OWNER, {
  keyword: "LINK",
  message: "",
  replies: [...VARS, "  "],
  appendFormLink: true,
  platforms: ["youtube"],
  extraKeywords: ["guide", "LINK"],
  excludeWords: ["spam"],
  delayMinSec: 30,
  delayMaxSec: 60,
  autoPauseAfter: 3,
});
assert.equal(ytSave.statusCode, 200, ytSave.body);
const ys = ytSave.json();
assert.deepEqual(ys.replies, VARS, "blank variants dropped");
assert.equal(ys.message, "", "no DM on a YouTube-only video");
assert.deepEqual(ys.safety, { extraKeywords: ["guide"], excludeWords: ["spam"], delayMinSec: 30, delayMaxSec: 60, autoPauseAfter: 3 });
const ytRule = automations.find((r) => r.linkedPostId === "p-yt" && r.platform === "youtube")!;
assert.equal(ytRule.matchMode, "word", "whole words after normalising");
assert.deepEqual(ytRule.keywords, ["LINK", "guide"]);
assert.deepEqual(ytRule.publicReplies, VARS);
assert.equal(ytRule.steps[0].text, VARS[0]);
assert.equal(ytRule.replyDelayMinSec, 30);
assert.equal(ytRule.autoPauseAfter, 3);
assert.equal(ytRule.bindStatus, "bound");

// The dry run: the whole pipeline, nothing posted (item 7).
const dry = (await call("POST", "/clients/c-tor/triggers/video/p-yt/test", OWNER, { text: "Link!!", platforms: ["youtube"] })).json().results[0];
assert.equal(dry.matched, true, "punctuation does not matter");
assert.equal(dry.variant.of, 3);
assert.ok(dry.wouldSend.text.length > 0 && !dry.wouldSend.text.includes("{"), "merge fields filled");
assert.equal(dry.pipeline.posted, false);
assert.ok(dry.pipeline.delaySec >= 30 && dry.pipeline.delaySec <= 60);
assert.deepEqual(dry.pipeline.hourly, { used: 0, cap: 12, wouldQueue: false });
assert.equal(dry.pipeline.quota.wouldQueue, true, "over today's quota it would wait for midnight Pacific");
assert.equal((await call("POST", "/clients/c-tor/triggers/video/p-yt/test", OWNER, { text: "linkedin spam LINK", platforms: ["youtube"] })).json().results[0].matched, false, "an exclude word stops it");
assert.equal(zcalls.length, 0, "the dry run posts nothing");

// The card: replies, clicks, leads and the problem to fix (items 6 and 8).
ytRule.sentCount = 4;
RUNS = [
  { automationId: ytRule.id, status: "replied", failKind: null, reason: null, updatedAt: new Date(Date.now() - 60_000), retryAt: null },
  { automationId: ytRule.id, status: "failed", failKind: "token", reason: "Reconnect needed: invalid_grant", updatedAt: new Date(), retryAt: null },
  { automationId: ytRule.id, status: "queued", failKind: null, reason: "Queued: today's YouTube quota is used up.", updatedAt: new Date(), retryAt: new Date() },
];
const ytCard = (await call("GET", "/clients/c-tor/triggers/videos")).json().videos.find((v: Row) => v.postId === "p-yt");
assert.deepEqual(ytCard.stats, { replies: 4, visits: 0, leads: 0, rate: null });
assert.equal(ytCard.health.issue.kind, "token");
assert.equal(ytCard.health.issue.fix, "reconnect");
assert.equal(ytCard.health.queued, 1);
assert.match(ytCard.health.queuedReason, /quota/);

// Auto-paused: the banner's Resume turns it back on and clears the streak (item 6).
Object.assign(ytRule, { status: "paused", autoPausedAt: new Date(), pauseReason: "Paused after 3 failed replies in a row.", consecutiveFailures: 3 });
const pausedE = (await call("GET", "/clients/c-tor/triggers/video/p-yt")).json();
assert.match(pausedE.platforms.find((p: Row) => p.platform === "youtube").autoPaused.reason, /Paused after 3/);
assert.equal(pausedE.health.issue.kind, "paused");
assert.equal((await call("POST", "/clients/c-tor/triggers/video/p-yt/resume", VIEWER)).statusCode, 403);
const resumed = await call("POST", "/clients/c-tor/triggers/video/p-yt/resume", OWNER);
assert.equal(resumed.statusCode, 200, resumed.body);
assert.equal(ytRule.status, "live");
assert.equal(ytRule.autoPausedAt, null);
assert.equal(ytRule.consecutiveFailures, 0);
assert.equal(resumed.json().platforms.find((p: Row) => p.platform === "youtube").autoPaused, null);

// Instagram keeps the DM box: a DM platform needs the DM.
const mixed = await call("PUT", "/clients/c-tor/triggers/video/p-next", OWNER, { keyword: "SYSTEM", message: "", replies: ["r1"], appendFormLink: true, platforms: ["instagram"] });
assert.equal(mixed.statusCode, 400, "Instagram needs the DM");
assert.ok(mixed.json().problems.includes("Write the DM message."));

console.log("triggers.check (api): all checks passed");
await app.close();
