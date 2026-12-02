// K1's one-click, end to end through J1's real entry path: one call makes the
// video's landing page AND its calendar-linked keyword rules (Instagram DM,
// TikTok and YouTube replies, X DM, through routes/triggers.ts videoEntry),
// each live and linked to the video (waiting for publish), the DM carrying
// {form_link}, which now resolves to the page's torerone.com link. Pressing
// again makes nothing new. Polly may; viewers and other brands may not; no
// comment keyword in the transcript: nothing is made. Prisma and Zernio faked.
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
process.env.JWT_SECRET = "one-click-check-secret";

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { getPrisma } = await import("@toreroflow/db");
const { env } = await import("../env");
const { setZernio } = await import("../dm/service");
const { triggerRoutes } = await import("./triggers");
const { landingPageRoutes } = await import("./landingPages");
Object.assign(env, { LANDING_PAGE_BASE_URL: "https://torerone.com" });

type Row = Record<string, any>;
let n = 0;
const nid = (p: string) => `${p}${++n}`;
const CLIENTS: Row[] = [
  { id: "c-tor", agencyId: "A", name: "Torerone", providerProfileId: "prof-t", deletedAt: null, senderEmail: null },
  { id: "c-dud", agencyId: "A", name: "Dud Rents", providerProfileId: "prof-d", deletedAt: null, senderEmail: null },
];
const SOCIALS: Row[] = [
  { id: "sa-ig", clientId: "c-tor", platform: "instagram", handle: "tore.rone", status: "connected", providerAccountId: "z-ig", dmAccount: { transport: "native", status: "active", automationsPausedAt: null } },
  { id: "sa-tt", clientId: "c-tor", platform: "tiktok", handle: "torerone", status: "connected", providerAccountId: "z-tt", dmAccount: null },
  { id: "sa-yt", clientId: "c-tor", platform: "youtube", handle: "torerone", status: "connected", providerAccountId: "z-yt", dmAccount: null },
  { id: "sa-x", clientId: "c-tor", platform: "x", handle: "torerone", status: "connected", providerAccountId: "z-x", dmAccount: null },
  { id: "sa-dtt", clientId: "c-dud", platform: "tiktok", handle: "dudrents", status: "connected", providerAccountId: "z-dtt", dmAccount: null },
];
const SPEECH = [{ start: 0, end: 3, text: "If you want the playbook, comment the word SYSTEM below." }];
const POSTS: Row[] = [
  { id: "p-sys", clientId: "c-tor", mediaAssetId: "m1", deletedAt: null, status: "scheduled", createdAt: new Date(2), mediaAsset: { id: "m1", draftCopy: { name: "How I Run a 50-Video System" }, originalName: "a.mp4", coverKey: null, thumbDeletedAt: null, transcript: SPEECH } },
  { id: "p-none", clientId: "c-tor", mediaAssetId: "m2", deletedAt: null, status: "scheduled", createdAt: new Date(1), mediaAsset: { id: "m2", draftCopy: { name: "Daily Content" }, originalName: "b.mp4", coverKey: null, thumbDeletedAt: null, transcript: [{ text: "Follow for more. DM me GUIDE. Link in bio." }] } },
  { id: "p-dud", clientId: "c-dud", mediaAssetId: "m3", deletedAt: null, status: "scheduled", createdAt: new Date(3), mediaAsset: { id: "m3", draftCopy: { name: "Dud tour" }, originalName: "c.mp4", coverKey: null, thumbDeletedAt: null, transcript: SPEECH } },
];
const soon = new Date(Date.now() + 3 * 86_400_000);
const TARGETS: Row[] = [
  { id: "t1", postId: "p-sys", socialAccountId: "sa-ig", platform: "instagram", status: "scheduled", scheduledAt: soon, publishedAt: null, platformPostId: null, remoteUrl: null, remotePostId: null, error: null },
  { id: "t2", postId: "p-sys", socialAccountId: "sa-tt", platform: "tiktok", status: "scheduled", scheduledAt: soon, publishedAt: null, platformPostId: null, remoteUrl: null, remotePostId: null, error: null },
  { id: "t3", postId: "p-sys", socialAccountId: "sa-yt", platform: "youtube", status: "scheduled", scheduledAt: soon, publishedAt: null, platformPostId: null, remoteUrl: null, remotePostId: null, error: null },
  { id: "t4", postId: "p-none", socialAccountId: "sa-tt", platform: "tiktok", status: "scheduled", scheduledAt: soon, publishedAt: null, platformPostId: null, remoteUrl: null, remotePostId: null, error: null },
  { id: "t5", postId: "p-dud", socialAccountId: "sa-dtt", platform: "tiktok", status: "scheduled", scheduledAt: soon, publishedAt: null, platformPostId: null, remoteUrl: null, remotePostId: null, error: null },
];
let automations: Row[] = [];
let pages: Row[] = [];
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
fake("user", { findFirst: async ({ where }: Row) => (where.id === "viewer1" ? { id: "viewer1", agencyId: "A", role: "viewer" } : where.id === "u1" || where.role === "owner" ? { id: "u1", agencyId: "A", role: "owner" } : null), findUnique: async () => null });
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
    automations.filter((a) => a.clientId === where.clientId && inList(a.platform, where.platform) && (typeof where.linkedPostId === "string" ? a.linkedPostId === where.linkedPostId : true) && (where.deletedAt === null ? !a.deletedAt : true)),
  create: async ({ data }: Row) => {
    const row = { id: nid("au"), ...ROW, createdAt: new Date(), updatedAt: new Date(), ...data };
    automations.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => apply(automations.find((a) => a.id === where.id)!, data),
});
const postView = (p: Row) => ({ ...p, targets: TARGETS.filter((t) => t.postId === p.id).map((t) => ({ ...t, socialAccount: SOCIALS.find((s) => s.id === t.socialAccountId) })) });
fake("post", {
  findUnique: async ({ where }: Row) => {
    const p = POSTS.find((x) => x.id === where.id);
    return p ? postView(p) : null;
  },
  findFirst: async ({ where }: Row) => {
    const p = POSTS.filter((x) => (where.id ? x.id === where.id : x.mediaAssetId === where.mediaAssetId) && x.clientId === where.clientId && !x.deletedAt)[0];
    return p ? postView(p) : null;
  },
  // LD1: the page's linked video on every page answer.
  findMany: async ({ where }: Row) => POSTS.filter((x) => where.id.in.includes(x.id) && x.clientId === where.clientId && !x.deletedAt).map((p) => ({ ...postView(p), status: "scheduled", mediaAsset: null })),
});
fake("postTarget", { update: async ({ where, data }: Row) => apply(TARGETS.find((t) => t.id === where.id)!, data) });
fake("landingPage", {
  findUnique: async ({ where }: Row) => pages.find((p) => (where.slug ? p.slug === where.slug : p.calendarPostId === where.calendarPostId)) ?? null,
  findFirst: async ({ where, include }: Row) => {
    const p = pages.find((x) => (where.id ? x.id === where.id : true) && (where.clientId ? x.clientId === where.clientId : true) && (where.calendarPostId ? x.calendarPostId === where.calendarPostId : true) && (where.enabled === undefined || x.enabled === where.enabled));
    return p ? (include?._count ? { ...p, _count: { leads: 0 } } : p) : null;
  },
  create: async ({ data }: Row) => {
    const row = { id: nid("lp"), enabled: true, thumbKey: null, destinationUrl: null, fileKey: null, fileName: null, fileSize: null, fileType: null, createdAt: new Date(), updatedAt: new Date(), ...data };
    pages.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => Object.assign(pages.find((p) => p.id === where.id)!, data),
  // L1: the entry's conversion badges read the video's page and its visits.
  findMany: async ({ where }: Row) => pages.filter((p) => p.clientId === where.clientId && (!where.calendarPostId?.in || where.calendarPostId.in.includes(p.calendarPostId))).map((p) => ({ ...p, _count: { leads: 0 } })),
});
fake("dmAutomationRun", { findMany: async () => [], findFirst: async () => null, count: async () => 0 });
fake("landingVisit", { findMany: async () => [] });
const zcalls: Row[] = [];
setZernio({
  listCommentAutomations: async () => [],
  createCommentAutomation: async (input: Row) => (zcalls.push({ fn: "create", ...input }), { id: nid("za") }),
  deleteCommentAutomation: async (id: string) => void zcalls.push({ fn: "delete", id }),
  updateCommentAutomation: async (id: string) => (zcalls.push({ fn: "update", id }), {}),
  postStatus: async () => ({ status: "published", platforms: [] }),
} as never);

const app = Fastify();
await app.register(jwt, { secret: env.JWT_SECRET });
await app.register(triggerRoutes);
await app.register(landingPageRoutes);
await app.ready();
const sign = (claims: Row) => `Bearer ${app.jwt.sign({ sub: "u1", agencyId: "A", ...claims } as never)}`;
const OWNER = sign({});
const VIEWER = sign({ sub: "viewer1", role: "viewer" });
const POLLY = sign({ role: "bot", bot: "polly" });
const call = (method: string, url: string, auth: string, payload?: unknown) => app.inject({ method: method as "POST", url, payload: payload as string, headers: { authorization: auth } });

// No comment keyword in the transcript: refused, nothing made.
{
  const r = await call("POST", "/clients/c-tor/landing-pages/one-click", POLLY, { postId: "p-none" });
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().reason, "no_cta");
  assert.equal(pages.length + automations.length, 0, "no page and no rule");
}
// Other brands, viewers: refused before anything is made.
assert.equal((await call("POST", "/clients/c-dud/landing-pages/one-click", POLLY, { postId: "p-dud" })).statusCode, 403);
assert.equal((await call("POST", "/clients/c-dud/landing-pages/one-click", OWNER, { postId: "p-dud" })).statusCode, 403);
assert.equal((await call("POST", "/clients/c-tor/landing-pages/one-click", VIEWER, { postId: "p-sys" })).statusCode, 403);
assert.equal(pages.length + automations.length, 0);

// Polly, by the uploaded video's id: the page AND the rules, in one call.
const a = await call("POST", "/clients/c-tor/landing-pages/one-click", POLLY, { assetId: "m1" });
assert.equal(a.statusCode, 201, a.body);
const A = a.json();
assert.equal(A.keyword, "SYSTEM");
assert.equal(A.page.slug, "how-i-run-a-50-video-system");
assert.equal(A.page.calendarPostId, "p-sys");
assert.deepEqual(A.ruleProblems, []);
assert.deepEqual(A.rules.map((r: Row) => r.platform).sort(), ["instagram", "tiktok", "x", "youtube"]);
assert.ok(A.rules.every((r: Row) => r.created && r.status === "live"), "each rule new and live");
assert.ok(!A.rules.some((r: Row) => r.platform === "linkedin"), "no LinkedIn reply rule");
assert.equal(A.created.rules, 4);
for (const r of automations) {
  assert.equal(r.clientId, "c-tor");
  assert.equal(r.linkedPostId, "p-sys", `${r.platform} rule linked to the calendar video`);
  assert.deepEqual(r.keywords, ["SYSTEM"]);
  assert.equal(r.steps[0].text, "Thanks for commenting! Fill out this quick form and I will email you the file: {form_link}");
  assert.equal(r.status, "live");
  if (r.platform !== "x") assert.equal(r.bindStatus, "waiting", `${r.platform} waits for publish`);
}
assert.equal(zcalls.filter((z) => z.fn === "create").length, 0, "nothing created at Zernio (the worker answers)");

// J1's entry now shows the page's form link (the {form_link} adapter lights up).
{
  const e = (await call("GET", "/clients/c-tor/triggers/video/p-sys", OWNER)).json();
  assert.equal(e.formLinkBare, "https://torerone.com/v/how-i-run-a-50-video-system");
  assert.equal(e.formLink, "https://torerone.com/v/how-i-run-a-50-video-system?kw=SYSTEM&utm_medium=dm&utm_campaign=how-i-run-a-50-video-system&utm_content=SYSTEM");
  assert.equal(e.keyword, "SYSTEM");
  assert.equal(e.platforms.filter((p: Row) => p.on).length, 4);
}

// Pressed again (the owner, by post id): the same page and rules, nothing new, a custom message kept.
const rulesBefore = automations.length;
automations.forEach((r) => (r.steps = [{ type: "message", text: "My own words: {form_link}", button: null }]));
const b = await call("POST", "/clients/c-tor/landing-pages/one-click", OWNER, { postId: "p-sys" });
assert.equal(b.statusCode, 200, b.body);
assert.equal(b.json().page.id, A.page.id);
assert.equal(b.json().created.page, false);
assert.equal(b.json().created.rules, 0);
assert.equal(automations.length, rulesBefore, "no duplicate rules");
assert.equal(pages.length, 1, "no duplicate page");
assert.ok(automations.every((r) => r.steps[0].text === "My own words: {form_link}"), "a message saved in Workflows is not overwritten");

// A message without {form_link} is refused.
assert.equal((await call("POST", "/clients/c-tor/landing-pages/one-click", OWNER, { postId: "p-sys", dmText: "No link" })).json().reason, "no_form_link");

// Only through Torerone: Dud Rents' video cannot be reached from Torerone either.
assert.equal((await call("POST", "/clients/c-tor/landing-pages/one-click", OWNER, { postId: "p-dud" })).statusCode, 404);

await app.close();
console.log("oneClick.check: ok");
