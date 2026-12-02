// L3, the API half of Measure's funnel and the LinkedIn caption page, through
// the real auth hook and routes with Prisma faked:
//  - Torerone only: GET /clients/:id/measure/funnel answers 403 torerone_only
//    for Dud Rents and Caleb (owner, Polly, viewer), 404 outside the agency;
//  - Torerone: each landing page video's post keys, visits and leads, read by
//    the owner and a viewer alike;
//  - the LinkedIn caption's landing page is made at schedule, moved to the
//    slug it got when another page took it, and left alone when it exists;
//  - scope: no LinkedIn Company Page code and no LinkedIn keyword trigger in L3.
import assert from "node:assert/strict";
const EM_DASH = new RegExp(String.fromCharCode(0x2014));
import { readFileSync } from "node:fs";

process.env.JWT_SECRET = "measure-check-secret";

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { getPrisma } = await import("@toreroflow/db");
const { env } = await import("../env");
const { measureRoutes } = await import("./measure");
const { ensureCaptionLanding } = await import("./landingPages");

type Row = Record<string, any>;
const CLIENTS: Row[] = [
  { id: "c-tor", agencyId: "A", name: "Torerone", deletedAt: null },
  { id: "c-dud", agencyId: "A", name: "Dud Rents", deletedAt: null },
  { id: "c-cal", agencyId: "A", name: "Caleb", deletedAt: null },
];
let PAGES: Row[] = [
  { id: "lp1", clientId: "c-tor", slug: "free-guide", title: "Free guide", thumbKey: "c-tor/landing/lp1/thumb.jpg", calendarPostId: "p1", leads: 4, createdAt: new Date("2026-11-20") },
  { id: "lp2", clientId: "c-tor", slug: "studio-tour", title: "Studio tour", thumbKey: null, calendarPostId: "p2", leads: 0, createdAt: new Date("2026-11-21") },
  { id: "lp-dud", clientId: "c-dud", slug: "dud-page", title: "Dud", thumbKey: null, calendarPostId: "p-dud", leads: 9, createdAt: new Date("2026-11-21") },
];
const VISITS: Row[] = [
  { landingPageId: "lp1", count: 30 },
  { landingPageId: "lp1", count: 10 },
  { landingPageId: "lp-dud", count: 99 },
];
const TARGETS: Row[] = [
  { postId: "p1", platform: "instagram", platformPostId: "ig1" },
  { postId: "p1", platform: "linkedin", platformPostId: "urn:li:share:7" },
  { postId: "p1", platform: "youtube", platformPostId: null },
  { postId: "p2", platform: "tiktok", platformPostId: "tt2" },
];
const reads: string[] = [];

const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("botIdentity", { findUnique: async () => null });
fake("user", { findFirst: async ({ where }: Row) => ({ id: where.id, agencyId: "A", role: "owner" }), findUnique: async () => null });
fake("client", { findFirst: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id && c.agencyId === where.agencyId && !c.deletedAt) ?? null });
fake("landingPage", {
  findMany: async ({ where }: Row) => (reads.push(`pages:${where.clientId}`), PAGES.filter((p) => p.clientId === where.clientId && p.calendarPostId != null).map((p) => ({ ...p, _count: { leads: p.leads } }))),
  findUnique: async ({ where }: Row) => PAGES.find((p) => (where.slug ? p.slug === where.slug : p.calendarPostId === where.calendarPostId)) ?? null,
  create: async ({ data }: Row) => {
    const row = { id: `lp${PAGES.length + 1}`, ...data };
    PAGES.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => Object.assign(PAGES.find((p) => p.id === where.id)!, data),
});
fake("landingVisit", { findMany: async ({ where }: Row) => VISITS.filter((v) => where.landingPageId.in.includes(v.landingPageId)) });
fake("postTarget", { findMany: async ({ where }: Row) => TARGETS.filter((t) => where.postId.in.includes(t.postId) && t.platformPostId != null) });
fake("post", { findFirst: async ({ where }: Row) => (where.clientId === "c-tor" ? { id: where.id, mediaAsset: { id: "as1", draftCopy: { name: "Free starter guide" }, originalName: "g.mp4", coverKey: null, thumbDeletedAt: new Date() } } : null) });

const app = Fastify();
await app.register(jwt, { secret: env.JWT_SECRET });
const routes: string[] = [];
app.addHook("onRoute", (r) => {
  for (const m of [r.method].flat()) if (m !== "HEAD") routes.push(`${m} ${r.url}`);
});
await app.register(measureRoutes);
await app.ready();
const sign = (claims: Row) => `Bearer ${app.jwt.sign({ sub: "u1", agencyId: "A", ...claims } as never)}`;
const OWNER = sign({});
const VIEWER = sign({ role: "viewer" });
const POLLY = sign({ role: "bot", bot: "polly" });
const get = (url: string, auth = OWNER) => app.inject({ method: "GET", url, headers: { authorization: auth } });

// ---- Torerone only ----
assert.deepEqual(routes, ["GET /clients/:id/measure/funnel"]);
for (const brand of ["c-dud", "c-cal"]) {
  for (const auth of [OWNER, POLLY, VIEWER]) {
    const res = await get(`/clients/${brand}/measure/funnel`, auth);
    assert.equal(res.statusCode, 403, `${brand}: ${res.body}`);
    assert.equal(res.json().reason, "torerone_only");
  }
}
assert.equal((await get("/clients/c-nope/measure/funnel")).statusCode, 404);
assert.deepEqual(reads, [], "nothing read for another brand");
assert.equal((await app.inject({ method: "GET", url: "/clients/c-tor/measure/funnel" })).statusCode, 401, "signed in only");

// ---- Torerone's funnel ----
for (const auth of [OWNER, VIEWER]) {
  const res = await get("/clients/c-tor/measure/funnel", auth);
  assert.equal(res.statusCode, 200, res.body);
  const { pages } = res.json();
  assert.equal(pages.length, 2);
  const lp1 = pages.find((p: Row) => p.pageId === "lp1");
  assert.deepEqual(lp1.keys, ["instagram:ig1", "linkedin:urn:li:share:7"], "every post that went up; one not up yet has no key");
  assert.equal(lp1.visits, 40, "visits summed over days and sources");
  assert.equal(lp1.leads, 4);
  assert.match(lp1.thumbUrl, /^\/files\/c-tor\/landing\/lp1\/thumb\.jpg/, "a signed file link");
  const lp2 = pages.find((p: Row) => p.pageId === "lp2");
  assert.deepEqual([lp2.keys, lp2.visits, lp2.leads, lp2.thumbUrl], [["tiktok:tt2"], 0, 0, null]);
}
const keep = PAGES;
PAGES = [];
assert.deepEqual((await get("/clients/c-tor/measure/funnel")).json(), { pages: [] }, "no landing pages: an empty list");
PAGES = keep;

// ---- item 25: the LinkedIn caption's landing page ----
const base = env.LANDING_PAGE_BASE_URL.replace(/\/+$/, "");
const cap = (slug: string) => `Words\n\n${base}/v/${slug}?utm_source=linkedin&utm_medium=post&utm_campaign=${slug}`;
let out = await ensureCaptionLanding({ clientId: "c-tor", postId: "p-new", caption: cap("free-starter-guide"), createdById: "u1" });
assert.equal(out, cap("free-starter-guide"), "the slug was free: the page is made under it and the caption is unchanged");
const made = PAGES.find((p) => p.calendarPostId === "p-new")!;
assert.equal(made.slug, "free-starter-guide");
assert.equal(made.keyword, null, "no keyword: LinkedIn has no keyword rule");
out = await ensureCaptionLanding({ clientId: "c-tor", postId: "p-new2", caption: cap("old-prediction"), createdById: "u1" });
const made2 = PAGES.find((p) => p.calendarPostId === "p-new2")!;
assert.equal(made2.slug, "free-starter-guide-2", "the title's slug was taken in the meantime");
assert.equal(out, cap("free-starter-guide-2"), "so the caption's link and campaign move to the page that was made");
const n = PAGES.length;
assert.equal(await ensureCaptionLanding({ clientId: "c-tor", postId: "p-new3", caption: cap("studio-tour"), createdById: "u1" }), cap("studio-tour"), "a page that exists is linked as typed");
assert.equal(await ensureCaptionLanding({ clientId: "c-tor", postId: "p-new3", caption: "No link at all", createdById: "u1" }), "No link at all");
assert.equal(PAGES.length, n, "and neither makes a page");

// ---- scope: personal profile uploads and analytics only ----
const L3_FILES = [
  "../../../../packages/core/src/linkedinMeasure.ts",
  "../../../../packages/core/src/funnel.ts",
  "../../../../packages/core/src/footnotes.ts",
  "../../../../packages/media/src/linkedinPreflight.ts",
  "./measure.ts",
  "../../../worker/src/linkedin.ts",
  "../../../desktop/src/components/LinkedInCaption.tsx",
  "../../../desktop/src/components/analytics/LeadFunnel.tsx",
];
for (const f of L3_FILES) {
  const src = readFileSync(new URL(f, import.meta.url), "utf8");
  assert.equal(/organizationUrn|linkedin-organization|r_organization_social|w_organization_social/.test(src), false, `${f}: no LinkedIn Company Page code`);
  assert.equal(EM_DASH.test(src), false, `${f}: no em dashes`);
}
const core = await import("@toreroflow/core");
assert.equal((core.ENTRY_PLATFORMS as readonly string[]).includes("linkedin"), false, "no LinkedIn keyword trigger");

console.log("measure.check ok");
