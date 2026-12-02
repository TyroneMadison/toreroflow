// LinkedIn (J2), the API half, through the real auth hook and routes with
// Prisma and Zernio faked:
//  - Torerone only: every route the plugin registers answers 403
//    torerone_only for Dud Rents and Caleb, owners and Polly alike, and
//    connecting LinkedIn is refused the same way;
//  - viewers and bots read but never change;
//  - the Connected Accounts row: personal profile, Zernio profile "Default",
//    upload and analytics grants;
//  - Confirm match, Not this video, a post added by its link, Remove;
//  - the account import takes Torerone's LinkedIn from the unclaimed Default
//    profile, never another brand's, and no other brand gets LinkedIn at all.
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.JWT_SECRET = "linkedin-check-secret";

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { getPrisma } = await import("@toreroflow/db");
const { env } = await import("../env");
const { setZernio } = await import("../dm/service");
const { linkedinRoutes } = await import("./linkedin");
const { importProviderAccounts } = await import("../onboardingSweep");
const { TORERONE_PLATFORMS } = await import("../triggers/gate");

type Row = Record<string, any>;
let n = 0;
const CLIENTS: Row[] = [
  { id: "c-tor", agencyId: "A", name: "Torerone", providerProfileId: "prof-tor", deletedAt: null },
  { id: "c-dud", agencyId: "A", name: "Dud Rents", providerProfileId: "prof-dud", deletedAt: null },
  { id: "c-cal", agencyId: "A", name: "Caleb", providerProfileId: "prof-cal", deletedAt: null },
];
let SOCIALS: Row[] = [
  { id: "sa-li", clientId: "c-tor", platform: "linkedin", handle: "Tyrone Madison", displayName: "Tyrone Madison", providerAccountId: "z-li", status: "connected", deletedAt: null, connectedAt: new Date(), scopes: ["w_member_social", "r_member_postAnalytics"] },
];
const POSTS: Row[] = [
  { id: "p-a", clientId: "c-tor", deletedAt: null },
  { id: "p-b", clientId: "c-tor", deletedAt: null },
  { id: "p-c", clientId: "c-tor", deletedAt: null },
  { id: "p-dud", clientId: "c-dud", deletedAt: null },
];
let TARGETS: Row[] = [];
let MANUAL: Row[] = [
  { id: "m-open", clientId: "c-tor", socialAccountId: "sa-li", linkedinPostId: "urn:li:share:1", url: "https://www.linkedin.com/feed/update/urn:li:share:1/", content: "Morning routine", postedAt: new Date("2026-12-02T15:00:00Z"), status: "needs_confirm", calendarPostId: null, postTargetId: null, candidates: [{ postId: "p-a", title: "A", score: 0.5 }, { postId: "p-b", title: "B", score: 0.5 }] },
  { id: "m-open2", clientId: "c-tor", socialAccountId: "sa-li", linkedinPostId: "urn:li:share:2", url: null, content: "Studio", postedAt: null, status: "needs_confirm", calendarPostId: null, postTargetId: null, candidates: [{ postId: "p-a", title: "A", score: 0.4 }, { postId: "p-b", title: "B", score: 0.4 }] },
];
const pick = (row: Row, select?: Row) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row);
const statusIn = (v: string, c: unknown) => (c && typeof c === "object" && "in" in (c as Row) ? (c as Row).in.includes(v) : c === undefined || c === v);

const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("botIdentity", { findUnique: async () => null });
fake("user", { findFirst: async ({ where }: Row) => ({ id: where.id, agencyId: "A", role: "owner" }), findUnique: async () => null });
fake("client", {
  findFirst: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id && c.agencyId === where.agencyId && !c.deletedAt) ?? null,
  findUnique: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id) ?? null,
  findUniqueOrThrow: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id)!,
  findMany: async ({ where }: Row) => CLIENTS.filter((c) => c.id !== where.id.not && c.providerProfileId != null),
});
fake("socialAccount", {
  findFirst: async ({ where, select }: Row) => {
    const s = SOCIALS.find(
      (x) =>
        x.clientId === where.clientId &&
        (where.platform === undefined || x.platform === where.platform) &&
        (where.providerAccountId === undefined || x.providerAccountId === where.providerAccountId) &&
        (where.status === undefined || x.status === where.status) &&
        !x.deletedAt,
    );
    return s ? pick(s, select) : null;
  },
  findMany: async () => [],
  create: async ({ data }: Row) => {
    const row = { id: `sa${++n}`, deletedAt: null, ...data };
    SOCIALS.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => Object.assign(SOCIALS.find((s) => s.id === where.id)!, data),
});
fake("metricSnapshot", { findFirst: async () => null, create: async () => ({}), update: async () => ({}) });
fake("post", {
  findFirst: async ({ where, select }: Row) => {
    const p = POSTS.find((x) => x.id === where.id && x.clientId === where.clientId && !x.deletedAt);
    if (!p) return null;
    return { id: p.id, targets: TARGETS.filter((t) => t.postId === p.id && t.socialAccountId === select.targets.where.socialAccountId) };
  },
  findMany: async ({ where }: Row) => POSTS.filter((p) => p.clientId === where.clientId && p.mediaAssetId === where.mediaAssetId && !p.deletedAt).map((p) => ({ id: p.id })),
});
// L3: videos and landing pages for the LinkedIn caption box (upload-check).
POSTS[0]!.mediaAssetId = "as-sched";
const ASSETS: Row[] = [
  { id: "as-new", clientId: "c-tor", kind: "video", durationSec: 42, storageKey: "nope/as-new.mp4", sourceDeletedAt: null, draftCopy: { name: "Free starter guide" }, originalName: "guide.mp4" },
  { id: "as-sched", clientId: "c-tor", kind: "video", durationSec: 42, storageKey: null, sourceDeletedAt: null, draftCopy: { name: "Studio tour" }, originalName: "s.mp4" },
  { id: "as-long", clientId: "c-tor", kind: "video", durationSec: 700, storageKey: null, sourceDeletedAt: null, draftCopy: { name: "Long one" }, originalName: "l.mp4" },
  { id: "as-dud", clientId: "c-dud", kind: "video", durationSec: 42, storageKey: null, sourceDeletedAt: null, draftCopy: { name: "Dud" }, originalName: "d.mp4" },
];
let PAGES: Row[] = [{ slug: "studio-tour", calendarPostId: "p-a", enabled: true }];
fake("mediaAsset", { findFirst: async ({ where }: Row) => ASSETS.find((a) => a.id === where.id && a.clientId === where.clientId) ?? null });
fake("landingPage", {
  findFirst: async ({ where }: Row) => PAGES.find((p) => where.calendarPostId.in.includes(p.calendarPostId) && p.enabled) ?? null,
  findUnique: async ({ where }: Row) => PAGES.find((p) => p.slug === where.slug) ?? null,
});
fake("postTarget", {
  findFirst: async ({ where }: Row) =>
    TARGETS.find((t) => (where.postId ? t.postId === where.postId : true) && t.socialAccountId === where.socialAccountId && (where.platformPostId ? t.platformPostId === where.platformPostId : true)) ?? null,
  findUnique: async ({ where }: Row) => TARGETS.find((t) => t.id === where.id) ?? null,
  findMany: async () => [],
  create: async ({ data }: Row) => {
    const row = { id: `t${++n}`, ...data };
    TARGETS.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => Object.assign(TARGETS.find((t) => t.id === where.id)!, data),
  delete: async ({ where }: Row) => void (TARGETS = TARGETS.filter((t) => t.id !== where.id)),
});
fake("postMetric", { deleteMany: async () => ({ count: 0 }) });
fake("linkedInManualPost", {
  count: async ({ where }: Row) => MANUAL.filter((m) => m.socialAccountId === where.socialAccountId && statusIn(m.status, where.status)).length,
  findMany: async ({ where }: Row) => MANUAL.filter((m) => m.socialAccountId === where.socialAccountId && m.status === where.status),
  findFirst: async ({ where }: Row) =>
    MANUAL.find((m) => (where.id ? m.id === where.id && m.clientId === where.clientId : m.postTargetId === where.postTargetId && statusIn(m.status, where.status))) ?? null,
  findUnique: async ({ where }: Row) => MANUAL.find((m) => m.socialAccountId === where.socialAccountId_linkedinPostId.socialAccountId && m.linkedinPostId === where.socialAccountId_linkedinPostId.linkedinPostId) ?? null,
  update: async ({ where, data }: Row) => Object.assign(MANUAL.find((m) => m.id === where.id)!, data),
  upsert: async ({ where, create, update }: Row) => {
    const k = where.socialAccountId_linkedinPostId;
    const m = MANUAL.find((x) => x.socialAccountId === k.socialAccountId && x.linkedinPostId === k.linkedinPostId);
    if (m) return Object.assign(m, update);
    const row = { id: `m${++n}`, ...create };
    MANUAL.push(row);
    return row;
  },
});

const zcalls: string[] = [];
const ZACCOUNTS: Row[] = [
  { _id: "z-li", platform: "linkedin", profileId: { _id: "prof-default", name: "Default" }, metadata: { accountType: "personal", scope: "w_member_social,r_member_postAnalytics" }, permissions: ["w_member_social", "r_member_postAnalytics"], displayName: "Tyrone Madison", username: "Tyrone Madison" },
  { _id: "z-ig", platform: "instagram", profileId: { _id: "prof-tor", name: "Torerone" }, username: "tore.rone" },
  { _id: "z-dud-li", platform: "linkedin", profileId: { _id: "prof-dud", name: "Dud Rents LLC" }, metadata: { accountType: "personal" }, username: "Dudley" },
];
setZernio({
  listAccounts: async (profileId?: string) => (zcalls.push(`list:${profileId ?? "all"}`), profileId ? ZACCOUNTS.filter((a) => a.profileId._id === profileId) : ZACCOUNTS),
  accountsForProfile: async (profileId: string) => ZACCOUNTS.filter((a) => a.profileId._id === profileId),
  accountHealth: async () => ({ status: "healthy", tokenValid: true, tokenExpiresAt: null, permissions: { posting: [{ scope: "w_member_social", granted: true }], analytics: [{ scope: "r_member_postAnalytics", granted: true }] } }),
  syncExternalPost: async (accountId: string, url: string) => (zcalls.push(`sync:${accountId}:${url}`), { platform: "linkedin", platformPostId: "urn:li:activity:9", url: "https://www.linkedin.com/feed/update/urn:li:activity:9/", content: null, publishedAt: "2026-12-02T18:00:00Z", mediaType: null, durationSec: null }),
} as never);

const app = Fastify();
await app.register(jwt, { secret: env.JWT_SECRET });
const { ZodError } = await import("zod");
app.setErrorHandler((e, _req, reply) => reply.status(e instanceof ZodError ? 400 : 500).send({ error: e instanceof Error ? e.message : "failed" }));
const routes: Array<{ method: string; url: string }> = [];
app.addHook("onRoute", (r) => {
  for (const method of [r.method].flat()) if (method !== "HEAD") routes.push({ method: String(method), url: r.url });
});
await app.register(linkedinRoutes);
await app.ready();
const sign = (claims: Row) => `Bearer ${app.jwt.sign({ sub: "u1", agencyId: "A", ...claims } as never)}`;
const OWNER = sign({});
const VIEWER = sign({ role: "viewer" });
const POLLY = sign({ role: "bot", bot: "polly" });
const call = (method: string, url: string, auth = OWNER, payload?: unknown) => app.inject({ method: method as "GET", url, payload: payload as string, headers: { authorization: auth } });

// ---- Torerone only, every route ----
assert.equal(routes.length, 7, `the plugin registers its routes (${routes.map((r) => r.url).join(", ")})`);
for (const brand of ["c-dud", "c-cal"]) {
  for (const r of routes) {
    const url = `${r.url.replace(":id", brand).replace(":matchId", "m-open").replace(":manualId", "m-open")}${r.url.endsWith("/matches") ? "?postId=p-dud" : r.url.endsWith("/upload-check") ? "?assetId=as-dud" : ""}`;
    for (const auth of [OWNER, POLLY, VIEWER]) {
      const res = await call(r.method, url, auth, r.method === "GET" || r.method === "DELETE" ? undefined : { postId: "p-dud", url: "https://www.linkedin.com/posts/x" });
      assert.equal(res.statusCode, 403, `${r.method} ${url} must be 403 for ${brand}, got ${res.statusCode}`);
      assert.equal(res.json().reason, "torerone_only");
    }
  }
}
assert.equal((await call("GET", "/clients/c-nope/linkedin/status")).statusCode, 404, "a brand outside the agency is 404");
assert.equal(zcalls.length, 0, "nothing reached Zernio for another brand");
assert.equal(MANUAL.find((m) => m.id === "m-open")!.status, "needs_confirm", "nothing changed");
assert.ok(TORERONE_PLATFORMS.has("linkedin") && TORERONE_PLATFORMS.has("x"), "connecting LinkedIn is Torerone only (POST /clients/:id/accounts/:platform)");

// ---- L3 items 25 and 26: what the schedule screen's LinkedIn box needs ----
let up = await call("GET", "/clients/c-tor/linkedin/upload-check?assetId=as-new");
assert.equal(up.statusCode, 200, up.body);
assert.deepEqual(up.json(), {
  slug: "free-starter-guide",
  link: "https://torerone.com/v/free-starter-guide?utm_source=linkedin&utm_medium=post&utm_campaign=free-starter-guide",
  existing: false,
  problems: [],
}, "the slug the video's page will get, the tracked link, and no preflight problem for a file not on disk (the publish job checks it)");
PAGES.push({ slug: "free-starter-guide", calendarPostId: "p-other", enabled: true });
assert.equal((await call("GET", "/clients/c-tor/linkedin/upload-check?assetId=as-new")).json().slug, "free-starter-guide-2", "a slug another page has is not reused");
up = await call("GET", "/clients/c-tor/linkedin/upload-check?assetId=as-sched", VIEWER);
assert.equal(up.statusCode, 200, "viewers may read it");
assert.deepEqual([up.json().slug, up.json().existing], ["studio-tour", true], "a video scheduled before keeps its page");
assert.match((await call("GET", "/clients/c-tor/linkedin/upload-check?assetId=as-long")).json().problems[0], /up to 10:00/, "the preflight's problems come back before anything is queued");
assert.equal((await call("GET", "/clients/c-tor/linkedin/upload-check?assetId=as-dud")).statusCode, 404, "another brand's video is not found here");
assert.equal((await call("GET", "/clients/c-tor/linkedin/upload-check")).statusCode, 400);
PAGES = PAGES.filter((p) => p.slug !== "free-starter-guide");

// ---- viewers and bots read, never write ----
assert.equal((await call("GET", "/clients/c-tor/linkedin/matches?postId=p-a", VIEWER)).statusCode, 200);
for (const auth of [VIEWER, POLLY]) {
  assert.equal((await call("POST", "/clients/c-tor/linkedin/matches/m-open/confirm", auth, { postId: "p-a" })).statusCode, 403);
  assert.equal((await call("POST", "/clients/c-tor/linkedin/link", auth, { postId: "p-c", url: "https://www.linkedin.com/posts/x" })).statusCode, 403);
  assert.equal((await call("DELETE", "/clients/c-tor/linkedin/manual/m-open", auth)).statusCode, 403);
}

// ---- the Connected Accounts row ----
const st = (await call("GET", "/clients/c-tor/linkedin/status")).json();
assert.equal(st.connected, true);
assert.equal(st.handle, "Tyrone Madison");
assert.equal(st.accountType, "personal");
assert.deepEqual(st.zernioProfile, { id: "prof-default", name: "Default", isBrandProfile: false });
assert.deepEqual(st.uploads, { scope: "w_member_social", granted: true });
assert.deepEqual(st.analytics, { scope: "r_member_postAnalytics", granted: true });
assert.match(st.note, /Default.*Nothing to move/);
assert.deepEqual(st.manual, { tagged: 0, waiting: 2 });

// ---- Confirm match ----
let m = (await call("GET", "/clients/c-tor/linkedin/matches?postId=p-a")).json();
assert.equal(m.connected, true);
assert.equal(m.linked, null);
assert.deepEqual(m.pending.map((p: Row) => p.id), ["m-open", "m-open2"], "both possible matches show on p-a");
assert.equal((await call("GET", "/clients/c-tor/linkedin/matches?postId=p-c")).json().pending.length, 0, "not on a video that is not a candidate");
assert.equal((await call("POST", "/clients/c-tor/linkedin/matches/m-open/confirm", OWNER, { postId: "p-c" })).statusCode, 400, "only one of the possible videos");
let res = await call("POST", "/clients/c-tor/linkedin/matches/m-open/confirm", OWNER, { postId: "p-a" });
assert.equal(res.statusCode, 200, res.body);
const t1 = TARGETS.find((t) => t.platformPostId === "urn:li:share:1")!;
assert.deepEqual({ postId: t1.postId, platform: t1.platform, status: t1.status, remoteUrl: t1.remoteUrl }, { postId: "p-a", platform: "linkedin", status: "posted", remoteUrl: "https://www.linkedin.com/feed/update/urn:li:share:1/" });
assert.equal(MANUAL.find((x) => x.id === "m-open")!.status, "confirmed");
assert.equal((await call("POST", "/clients/c-tor/linkedin/matches/m-open/confirm", OWNER, { postId: "p-a" })).statusCode, 409, "settled once");
m = (await call("GET", "/clients/c-tor/linkedin/matches?postId=p-a")).json();
assert.equal(m.linked.byHand, true);
assert.equal(m.linked.manualId, "m-open");

// ---- Not this video ----
res = await call("POST", "/clients/c-tor/linkedin/matches/m-open2/reject", OWNER, { postId: "p-b" });
assert.equal(res.json().status, "needs_confirm", "still possible for p-a");
assert.deepEqual(MANUAL.find((x) => x.id === "m-open2")!.candidates.map((c: Row) => c.postId), ["p-a"]);
res = await call("POST", "/clients/c-tor/linkedin/matches/m-open2/reject", OWNER, { postId: "p-a" });
assert.equal(res.json().status, "rejected", "no video left: rejected");
assert.equal(TARGETS.some((t) => t.platformPostId === "urn:li:share:2"), false, "nothing tagged");

// ---- a post made by hand, added by its link ----
assert.equal((await call("POST", "/clients/c-tor/linkedin/link", OWNER, { postId: "p-c", url: "https://www.linkedin.com/in/tyrone-madison/" })).statusCode, 400, "a profile link is refused");
res = await call("POST", "/clients/c-tor/linkedin/link", OWNER, { postId: "p-c", url: "https://www.linkedin.com/feed/update/urn:li:activity:9/?utm=x" });
assert.equal(res.statusCode, 200, res.body);
assert.deepEqual(zcalls.filter((c) => c.startsWith("sync:")), ["sync:z-li:https://www.linkedin.com/feed/update/urn:li:activity:9/"], "Zernio imports it by link");
const t9 = TARGETS.find((t) => t.platformPostId === "urn:li:activity:9")!;
assert.equal(t9.postId, "p-c");
assert.equal(t9.status, "posted");
assert.equal(MANUAL.find((x) => x.linkedinPostId === "urn:li:activity:9")!.status, "linked");
res = await call("POST", "/clients/c-tor/linkedin/link", OWNER, { postId: "p-b", url: "https://www.linkedin.com/feed/update/urn:li:activity:9/" });
assert.equal(res.statusCode, 409, "the same LinkedIn post cannot go on a second video");
assert.equal((await call("GET", "/clients/c-tor/linkedin/status")).json().manual.tagged, 2);

// ---- Remove (wrong video) ----
const linked = MANUAL.find((x) => x.linkedinPostId === "urn:li:activity:9")!;
assert.equal((await call("DELETE", `/clients/c-tor/linkedin/manual/${linked.id}`)).statusCode, 200);
assert.equal(TARGETS.some((t) => t.id === t9.id), false, "the target this feature made is gone");
assert.equal(linked.status, "rejected");

// ---- account import: the Default profile, Torerone only ----
SOCIALS = [];
zcalls.length = 0;
const tor = await importProviderAccounts({ accountsForProfile: async (p: string) => ZACCOUNTS.filter((a) => a.profileId._id === p), listAccounts: async () => ZACCOUNTS } as never, CLIENTS[0] as never);
assert.equal(tor.seen, 2, "Torerone: its Instagram plus the LinkedIn in Default");
const li = SOCIALS.find((s) => s.platform === "linkedin")!;
assert.equal(li.providerAccountId, "z-li", "Tyrone's LinkedIn, from the Default profile");
assert.deepEqual(li.scopes, ["w_member_social", "r_member_postAnalytics"], "its grants are kept");
assert.equal(SOCIALS.some((s) => s.providerAccountId === "z-dud-li"), false, "never a LinkedIn from another brand's profile");
SOCIALS = [];
const dud = await importProviderAccounts({ accountsForProfile: async (p: string) => ZACCOUNTS.filter((a) => a.profileId._id === p), listAccounts: async () => ZACCOUNTS } as never, CLIENTS[1] as never);
assert.equal(dud.seen, 0, "Dud Rents: its own LinkedIn is skipped, and Default is never looked at");
assert.equal(SOCIALS.length, 0);

console.log("linkedin.check (api) ok");
