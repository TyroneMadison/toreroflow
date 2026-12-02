// Landing pages and leads (K1), the API half, through the real auth hook, the
// Torerone gate, the routes and the CORS rules, with Prisma faked in memory:
// Torerone only (every management route 403 for Dud Rents and Caleb, Polly
// included), viewers read but never write, the one-click is idempotent and
// refuses without a comment keyword, the file attach/replace/remove, the
// public JSON (200, 404, no extra ids), the four-field submit (valid, invalid,
// Other, honeypot, rate limit, email status) and torerone.com-only CORS.
// LD1: deleting a page (leads kept, rules paused, views and file removed,
// races, brands) and the linked calendar video on every page in one query.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const storage = mkdtempSync(path.join(os.tmpdir(), "k1-landing-api-"));
process.env.JWT_SECRET = "landing-check-secret";
process.env.STORAGE_DIR = storage;

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { default: multipart } = await import("@fastify/multipart");
const { getPrisma } = await import("@toreroflow/db");
const { env } = await import("../env");
const { registerCors } = await import("../cors");
const { landingPageRoutes, publicLandingRoutes, pickKeyword, healthDeps } = await import("./landingPages");
const { publicLeadRoutes, resendWebhookRoutes } = await import("./leadLinks");
Object.assign(env, { STORAGE_DIR: storage, PUBLIC_API_URL: "https://api.example.test", LANDING_PAGE_BASE_URL: "https://torerone.com", RESEND_API_KEY: "re_test", IS_PRODUCTION: true, ALLOWED_ORIGINS: ["https://app.torerone.com"] });

type Row = Record<string, any>;
let n = 0;
const nid = (p: string) => `${p}${++n}`;
const CLIENTS: Row[] = [
  { id: "toro", agencyId: "A", name: "Torerone", deletedAt: null, senderEmail: null, senderName: null, replyTo: null },
  { id: "dud", agencyId: "A", name: "Dud Rents", deletedAt: null, senderEmail: null, senderName: null, replyTo: null },
  { id: "caleb", agencyId: "A", name: "Caleb", deletedAt: null, senderEmail: null, senderName: null, replyTo: null },
];
const USERS: Row[] = [
  { id: "owner1", agencyId: "A", role: "owner", createdAt: new Date(0) },
  { id: "viewer1", agencyId: "A", role: "viewer", createdAt: new Date(1) },
];
const SPEECH = [{ start: 0, end: 2, text: "If you want the playbook," }, { start: 2, end: 4, text: "comment the word SYSTEM below." }];
const ASSETS: Row[] = [
  { id: "as1", clientId: "toro", draftCopy: { name: "How I Run a 50-Video System" }, originalName: "v1.mp4", coverKey: null, thumbDeletedAt: null, transcript: SPEECH },
  { id: "as2", clientId: "toro", draftCopy: null, originalName: "Quiet video.mp4", coverKey: null, thumbDeletedAt: null, transcript: [{ text: "Follow for more. Link in bio." }] },
  { id: "as3", clientId: "dud", draftCopy: null, originalName: "dud.mp4", coverKey: null, thumbDeletedAt: null, transcript: SPEECH },
];
const POSTS: Row[] = [
  { id: "p1", clientId: "toro", mediaAssetId: "as1", deletedAt: null, createdAt: new Date(10) },
  { id: "p2", clientId: "toro", mediaAssetId: "as2", deletedAt: null, createdAt: new Date(11) },
  { id: "p3", clientId: "dud", mediaAssetId: "as3", deletedAt: null, createdAt: new Date(12) },
  { id: "p4", clientId: "toro", mediaAssetId: null, deletedAt: null, createdAt: new Date(13) },
];
const TARGETS: Row[] = [
  { postId: "p1", platform: "instagram", publishedAt: null },
  { postId: "p1", platform: "youtube", publishedAt: new Date("2026-12-03T12:00:00Z") },
];
let pages: Row[] = [];
let leads: Row[] = [];
const touches: Row[] = [];
const emailSends: Row[] = [];
const buckets = new Map<string, number>();
const applyData = (r: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) r[k] = v && typeof v === "object" && !(v instanceof Date) && "increment" in v ? (r[k] ?? 0) + (v as Row).increment : v;
  r.updatedAt = new Date();
  return r;
};

const pick = <T extends Row>(row: T, select?: Row) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row);
function matches(row: Row, where: Row = {}): boolean {
  for (const [k, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (k === "OR") {
      if (!(cond as Row[]).some((c) => matches(row, c))) return false;
      continue;
    }
    if (k === "client") {
      const c = CLIENTS.find((x) => x.id === row.clientId);
      if (!c || (cond.deletedAt === null && c.deletedAt !== null) || (cond.agencyId && c.agencyId !== cond.agencyId)) return false;
      continue;
    }
    const v = row[k];
    if (cond === null) {
      if (v != null) return false;
    } else if (typeof cond === "object" && !(cond instanceof Date)) {
      if ("not" in cond && (cond.not === null ? v == null : v === cond.not)) return false;
      if ("in" in cond && !cond.in.includes(v)) return false;
    } else if (v !== cond) return false;
  }
  return true;
}
const withCount = (p: Row, include?: Row) => (include?._count ? { ...p, _count: { leads: leads.filter((l) => l.landingPageId === p.id).length } } : p);

const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("botIdentity", { findUnique: async () => null });
fake("user", {
  findFirst: async ({ where }: Row) => USERS.find((u) => (where.id ? u.id === where.id : true) && u.agencyId === where.agencyId && (where.role ? u.role === where.role : true)) ?? null,
});
fake("client", {
  findFirst: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id && c.agencyId === where.agencyId && c.deletedAt === null) ?? null,
  findUniqueOrThrow: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id)!,
  findUnique: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id) ?? null,
  update: async ({ where, data }: Row) => Object.assign(CLIENTS.find((c) => c.id === where.id)!, data),
});
fake("mediaAsset", { findFirst: async ({ where }: Row) => ASSETS.find((a) => a.id === where.id && a.clientId === where.clientId) ?? null });
fake("post", {
  findFirst: async ({ where, select }: Row) => {
    const p = POSTS.filter((x) => matches(x, where)).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!p) return null;
    const asset = ASSETS.find((a) => a.id === p.mediaAssetId) ?? null;
    return { id: p.id, ...(select?.mediaAsset ? { mediaAsset: asset } : {}) };
  },
});
// LD1: the linked videos of a page list, one query however many pages (counted).
let postFindMany = 0;
(prisma.post as Row).findMany = async ({ where }: Row) => {
  postFindMany++;
  return POSTS.filter((x) => matches(x, where)).map((p) => ({
    id: p.id,
    clientId: p.clientId,
    status: p.status ?? "scheduled",
    mediaAsset: ASSETS.find((a) => a.id === p.mediaAssetId) ?? null,
    targets: TARGETS.filter((t) => t.postId === p.id).map((t) => ({ platform: t.platform, scheduledAt: t.scheduledAt ?? null, publishedAt: t.publishedAt ?? null })),
  }));
};
fake("postTarget", { findMany: async ({ where }: Row) => TARGETS.filter((t) => t.postId === where.postId) });
fake("landingPage", {
  findUnique: async ({ where, select }: Row) => {
    const p = pages.find((x) => (where.slug ? x.slug === where.slug : x.calendarPostId === where.calendarPostId)) ?? null;
    return p ? pick(p, select) : null;
  },
  findFirst: async ({ where, include }: Row) => {
    const p = pages.find((x) => matches(x, where));
    return p ? withCount(p, include) : null;
  },
  findMany: async ({ where, include }: Row) => pages.filter((x) => matches(x, where)).map((p) => withCount(p, include)),
  create: async ({ data }: Row) => {
    const row = { id: nid("lp"), enabled: true, thumbKey: null, destinationUrl: null, fileKey: null, fileName: null, fileSize: null, fileType: null, createdAt: new Date(), updatedAt: new Date(), ...data };
    pages.push(row);
    return row;
  },
  update: async ({ where, data, include }: Row) => {
    const p = pages.find((x) => x.id === where.id)!;
    Object.assign(p, data, { updatedAt: new Date() });
    return withCount(p, include);
  },
  // LD1: the schema's onDelete rules: leads SET NULL, visits CASCADE; a missing row is P2025.
  delete: async ({ where }: Row) => {
    const i = pages.findIndex((x) => x.id === where.id);
    if (i < 0) throw Object.assign(new Error("Record to delete does not exist."), { code: "P2025" });
    const [p] = pages.splice(i, 1);
    for (const l of leads) if (l.landingPageId === p!.id) l.landingPageId = null;
    for (let j = visits.length - 1; j >= 0; j--) if (visits[j]!.landingPageId === p!.id) visits.splice(j, 1);
    return p;
  },
});
fake("landingLead", {
  findFirst: async ({ where }: Row) => leads.find((l) => matches(l, where)) ?? null,
  findMany: async ({ where, distinct, include }: Row) => {
    let rows = leads.filter((l) => matches(l, where));
    if (distinct) rows = [...new Map(rows.map((r) => [r.keyword, r])).values()];
    return rows.map((l) =>
      include?.page ? { ...l, page: pages.find((p) => p.id === l.landingPageId), touches: touches.filter((t) => t.leadId === l.id).slice(-1) } : l,
    );
  },
  create: async ({ data }: Row) => {
    const row = { id: nid("ld"), createdAt: new Date(), updatedAt: new Date(), emailSentAt: null, emailError: null, repeat: false, touchCount: 1, lastTouchAt: new Date(), verifiedAt: null, openedAt: null, unsubscribedAt: null, emailMessageId: null, emailDelivery: null, emailAttempts: 0, ...data };
    leads.push(row);
    return { id: row.id };
  },
  update: async ({ where, data }: Row) => applyData(leads.find((l) => l.id === where.id)!, data),
  updateMany: async ({ where, data }: Row) => ({ count: leads.filter((l) => matches(l, where)).map((l) => applyData(l, data)).length }),
  findUnique: async ({ where }: Row) => {
    const l = leads.find((x) => x.id === where.id);
    if (!l) return null;
    const p = pages.find((x) => x.id === l.landingPageId);
    return { ...l, page: p ? { ...p, client: CLIENTS.find((c) => c.id === p.clientId) } : null };
  },
});
fake("leadTouch", {
  create: async ({ data }: Row) => (touches.push({ id: nid("lt"), createdAt: new Date(), ...data }), {}),
  findMany: async ({ where }: Row) => touches.filter((t) => t.leadId === where.leadId).reverse(),
});
fake("emailSend", {
  create: async ({ data }: Row) => {
    const row = { id: nid("es"), delivery: null, deliveryAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
    emailSends.push(row);
    return { id: row.id };
  },
  findUniqueOrThrow: async ({ where }: Row) => emailSends.find((e) => e.id === where.id)!,
  findUnique: async ({ where }: Row) => emailSends.find((e) => (where.providerId ? e.providerId === where.providerId : e.id === where.id)) ?? null,
  findMany: async ({ where, take }: Row) => emailSends.filter((e) => e.clientId === where.clientId && e.kind === where.kind).reverse().slice(0, take),
  update: async ({ where, data }: Row) => applyData(emailSends.find((e) => e.id === where.id)!, data),
});
// L1: page views of each landing page (the "clicks" on the Workflows card).
const visits: Row[] = [];
fake("landingVisit", {
  upsert: async ({ where, create }: Row) => {
    const k = where.landingPageId_day_source;
    const v = visits.find((x) => x.landingPageId === k.landingPageId && x.day === k.day && x.source === k.source);
    if (v) v.count++;
    else visits.push({ ...create });
    return {};
  },
});
(prisma.landingVisit as Row).aggregate = async ({ where }: Row) => ({ _sum: { count: visits.filter((v) => v.landingPageId === where.landingPageId).reduce((n, v) => n + v.count, 0) || null } });
// LD1: keyword rules on a page's video (paused when their message needs {form_link}).
const rules: Row[] = [];
fake("dmAutomation", {
  findMany: async ({ where }: Row) => rules.filter((r) => matches(r, where)),
  updateMany: async ({ where, data }: Row) => ({ count: rules.filter((r) => matches(r, where)).map((r) => Object.assign(r, data)).length }),
});
fake("$transaction", async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma));
fake("rateLimitBucket", {
  upsert: async ({ where }: Row) => {
    const c = (buckets.get(where.key) ?? 0) + 1;
    buckets.set(where.key, c);
    return { count: c };
  },
  deleteMany: async () => ({ count: 0 }),
});

const app = Fastify({ logger: false });
await registerCors(app);
await app.register(jwt, { secret: env.JWT_SECRET });
await app.register(multipart);
await app.register(landingPageRoutes);
await app.register(publicLandingRoutes);
await app.register(publicLeadRoutes);
await app.register(resendWebhookRoutes);
await app.ready();

const token = (who: "owner" | "viewer" | "polly" | "bot") =>
  who === "owner" ? app.jwt.sign({ sub: "owner1", agencyId: "A" })
  : who === "viewer" ? app.jwt.sign({ sub: "viewer1", agencyId: "A", role: "viewer" })
  : who === "polly" ? app.jwt.sign({ sub: "polly-script", agencyId: "A", role: "bot", bot: "polly" })
  : app.jwt.sign({ sub: "other-script", agencyId: "A", role: "bot", bot: "scout" });
const call = (method: string, url: string, who: "owner" | "viewer" | "polly" | "bot" | null, payload?: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: method as never, url, headers: { ...(who ? { authorization: `Bearer ${token(who)}` } : {}), ...headers }, ...(payload !== undefined ? { payload: payload as never } : {}) });

const BOUNDARY = "----k1boundary";
const multipartBody = (filename: string, type: string, content: string | Buffer) =>
  Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`),
    Buffer.isBuffer(content) ? content : Buffer.from(content),
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
const upload = (url: string, who: "owner" | "viewer" | "polly", filename: string, type: string, content: string | Buffer) =>
  call("PUT", url, who, multipartBody(filename, type, content), { "content-type": `multipart/form-data; boundary=${BOUNDARY}` });

// ---------------------------------------------------------------------------
// The keyword rule (pure)
// ---------------------------------------------------------------------------
{
  const t = "If you want it, comment the word SYSTEM below.";
  assert.deepEqual(pickKeyword(t, undefined, false), { ok: true, keyword: "SYSTEM", detected: true });
  assert.deepEqual(pickKeyword(t, "system", false), { ok: true, keyword: "SYSTEM", detected: true });
  assert.equal((pickKeyword(t, "OTHER", false) as { reason: string }).reason, "keyword_not_in_transcript");
  assert.deepEqual(pickKeyword(t, "OTHER", true), { ok: true, keyword: "OTHER", detected: false });
  for (const noCta of ["Follow for more.", "DM me GUIDE.", "Send me a DM.", "Link in bio.", ""]) {
    assert.equal((pickKeyword(noCta, undefined, false) as { reason: string }).reason, "no_cta", noCta);
    assert.equal((pickKeyword(noCta, "GUIDE", false) as { reason: string }).reason, "no_cta", noCta);
  }
  assert.equal((pickKeyword("", "!!!", true) as { reason: string }).reason, "bad_keyword");
}

// ---------------------------------------------------------------------------
// One-click on Torerone
// ---------------------------------------------------------------------------
{
  // No comment keyword in the transcript: refused, nothing made.
  const r = await call("POST", "/clients/toro/landing-pages/one-click", "owner", { postId: "p2" });
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().reason, "no_cta");
  assert.match(r.json().error, /^No comment keyword found in the transcript/);
  assert.equal(pages.length, 0);

  // The stored transcript asks for SYSTEM: the page is made.
  const a = await call("POST", "/clients/toro/landing-pages/one-click", "owner", { postId: "p1" });
  assert.equal(a.statusCode, 201, a.body);
  const A = a.json();
  assert.equal(A.keyword, "SYSTEM");
  assert.equal(A.detected, true);
  assert.equal(A.created.page, true);
  assert.equal(A.page.slug, "how-i-run-a-50-video-system");
  assert.equal(A.page.calendarPostId, "p1");
  assert.equal(A.page.formLink, "https://torerone.com/v/how-i-run-a-50-video-system");
  assert.ok(!A.page.formLink.includes("api."), "never the API host");

  // Pressed again (by asset id this time): the same page, nothing new.
  const b = await call("POST", "/clients/toro/landing-pages/one-click", "owner", { assetId: "as1" });
  assert.equal(b.statusCode, 200);
  assert.equal(b.json().page.id, A.page.id);
  assert.equal(b.json().created.page, false);
  assert.equal(pages.length, 1);

  // A keyword the transcript does not ask for needs manualKeyword.
  assert.equal((await call("POST", "/clients/toro/landing-pages/one-click", "owner", { postId: "p2", keyword: "GUIDE" })).json().reason, "no_cta");
  const m = await call("POST", "/clients/toro/landing-pages/one-click", "owner", { postId: "p2", keyword: "guide", manualKeyword: true });
  assert.equal(m.statusCode, 201);
  assert.equal(m.json().page.keyword, "GUIDE");
  assert.equal(m.json().detected, false);
  assert.equal(m.json().page.slug, "quiet-video");

  // Other refusals.
  assert.equal((await call("POST", "/clients/toro/landing-pages/one-click", "owner", { postId: "nope" })).statusCode, 404);
  assert.equal((await call("POST", "/clients/toro/landing-pages/one-click", "owner", { assetId: "unscheduled" })).json().reason, "no_post");
  assert.equal((await call("POST", "/clients/toro/landing-pages/one-click", "owner", { postId: "p1", dmText: "No link here" })).json().reason, "no_form_link");
  assert.equal((await call("POST", "/clients/toro/landing-pages/one-click", "owner", {})).statusCode, 400);
  // Another brand's video cannot be reached through Torerone.
  assert.equal((await call("POST", "/clients/toro/landing-pages/one-click", "owner", { postId: "p3" })).statusCode, 404);

  // Polly (full access) may; a viewer and a whitelist-only bot may not.
  assert.equal((await call("POST", "/clients/toro/landing-pages/one-click", "polly", { postId: "p1" })).statusCode, 200);
  const v = await call("POST", "/clients/toro/landing-pages/one-click", "viewer", { postId: "p1" });
  assert.equal(v.statusCode, 403);
  assert.equal(v.json().reason, "viewer_read_only");
  assert.equal((await call("POST", "/clients/toro/landing-pages/one-click", "bot", { postId: "p1" })).statusCode, 403);
  assert.equal((await call("POST", "/clients/toro/landing-pages/one-click", null, { postId: "p1" })).statusCode, 401);
}
const pageA = pages.find((p) => p.calendarPostId === "p1")!;
const pageB = pages.find((p) => p.calendarPostId === "p2")!;

// ---------------------------------------------------------------------------
// Torerone only: every management route is 403 for any other brand, Polly included
// ---------------------------------------------------------------------------
const ROUTES: Array<[string, string, unknown?]> = [
  ["GET", "/clients/:c/landing-pages"],
  ["GET", `/clients/:c/landing-pages/${pageA.id}`],
  ["PATCH", `/clients/:c/landing-pages/${pageA.id}`, { enabled: false }],
  ["DELETE", `/clients/:c/landing-pages/${pageA.id}/file`],
  ["GET", "/clients/:c/landing-pages/leads"],
  ["GET", "/clients/:c/landing-pages/leads.csv"],
  ["POST", "/clients/:c/landing-pages/scan", { transcript: "comment GUIDE" }],
  ["GET", "/clients/:c/sender-email"],
  ["PUT", "/clients/:c/sender-email", { senderEmail: "x@example.com" }],
  ["POST", "/clients/:c/landing-pages/one-click", { postId: "p3" }],
  ["POST", "/clients/:c/landing-pages", { postId: "p3" }],
  // L1: the Contacted toggle and the new filters.
  ["PATCH", "/clients/:c/landing-pages/leads/ld-any", { contacted: true }],
  ["GET", "/clients/:c/landing-pages/leads?source=youtube&heard=YouTube"],
  ["GET", "/clients/:c/landing-pages/leads.csv?source=youtube"],
];
for (const brand of ["dud", "caleb"]) {
  for (const who of ["owner", "polly"] as const) {
    for (const [method, url, body] of ROUTES) {
      const r = await call(method, url.replace(":c", brand), who, body);
      assert.equal(r.statusCode, 403, `${who} ${method} ${url} on ${brand}: ${r.statusCode}`);
      assert.equal(r.json().reason, "torerone_only");
    }
    const f = await upload(`/clients/${brand}/landing-pages/${pageA.id}/file`, who, "a.pdf", "application/pdf", "%PDF");
    assert.equal(f.statusCode, 403, `${who} file upload on ${brand}`);
  }
}
assert.equal(pages.filter((p) => p.clientId !== "toro").length, 0, "no page was ever made for another brand");
assert.equal(CLIENTS.find((c) => c.id === "dud")!.senderEmail, null, "nothing changed on Dud Rents");
assert.equal((await call("GET", "/clients/elsewhere/landing-pages", "owner")).statusCode, 404, "a brand outside the agency is 404");
// Torerone: the same reads are 200.
for (const url of ["/clients/toro/landing-pages", `/clients/toro/landing-pages/${pageA.id}`, "/clients/toro/landing-pages/leads", "/clients/toro/landing-pages/leads.csv", "/clients/toro/sender-email"]) {
  assert.equal((await call("GET", url, "owner")).statusCode, 200, url);
  assert.equal((await call("GET", url, "viewer")).statusCode, 200, `viewer reads ${url}`);
}

// ---------------------------------------------------------------------------
// The per-video file: attach, replace, remove
// ---------------------------------------------------------------------------
{
  const url = `/clients/toro/landing-pages/${pageA.id}/file`;
  assert.equal((await upload(url, "viewer", "a.pdf", "application/pdf", "%PDF")).statusCode, 403);
  const bad = await upload(url, "owner", "run.exe", "application/x-msdownload", "MZ");
  assert.equal(bad.statusCode, 415);
  const a = await upload(url, "owner", "50-Video-System-Playbook.pdf", "application/pdf", "%PDF-1.4 first");
  assert.equal(a.statusCode, 200, a.body);
  assert.equal(a.json().page.file.name, "50-Video-System-Playbook.pdf");
  assert.equal(a.json().page.file.size, 14);
  const firstKey = pageA.fileKey;
  assert.ok(existsSync(path.join(storage, firstKey)));
  const b = await upload(url, "polly", "v2.pdf", "application/pdf", "%PDF-1.4 second version");
  assert.equal(b.statusCode, 200);
  assert.equal(b.json().page.file.name, "v2.pdf");
  assert.ok(!existsSync(path.join(storage, firstKey)), "the replaced file is gone");
  assert.ok(existsSync(path.join(storage, pageA.fileKey)));
  const empty = await upload(url, "owner", "e.pdf", "application/pdf", "");
  assert.equal(empty.statusCode, 400);
  // Remove, then attach again for the submit tests below.
  const keyBefore = pageA.fileKey;
  const d = await call("DELETE", url, "owner");
  assert.equal(d.json().page.file, null);
  assert.ok(!existsSync(path.join(storage, keyBefore)));
  await upload(url, "owner", "50-Video-System-Playbook.pdf", "application/pdf", "%PDF-1.4 final");
  assert.equal(readdirSync(path.join(storage, "toro/landing", pageA.id)).filter((f) => f.startsWith("file-")).length, 1);
}

// ---------------------------------------------------------------------------
// Public JSON
// ---------------------------------------------------------------------------
{
  const r = await call("GET", `/public/landing-pages/${pageA.slug}`, null, undefined, { origin: "https://torerone.com" });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["access-control-allow-origin"], "https://torerone.com");
  assert.equal(r.headers["access-control-allow-credentials"], undefined, "no credentials");
  const j = r.json();
  assert.deepEqual(Object.keys(j).sort(), ["fileName", "form", "hasFile", "keyword", "nextStep", "slug", "thumbnailUrl", "title", "video"]);
  assert.equal(j.nextStep, null, "no next step set: null, so the page hides it");
  assert.deepEqual(Object.keys(j.video).sort(), ["calendarPostId", "platforms", "publishedAt"]);
  assert.equal(j.title, "How I Run a 50-Video System");
  assert.equal(j.keyword, "SYSTEM");
  assert.deepEqual(j.video.platforms, ["instagram", "youtube"]);
  assert.equal(j.video.publishedAt, "2026-12-03T12:00:00.000Z");
  assert.deepEqual(j.form.fields, ["firstName", "lastName", "email", "heardAbout"]);
  assert.deepEqual(j.form.heardAboutOptions, ["YouTube", "LinkedIn", "Instagram", "TikTok", "X", "Friend", "Other"]);
  assert.equal(j.hasFile, true);
  assert.equal(j.fileName, "50-Video-System-Playbook.pdf");
  assert.ok(!JSON.stringify(j).includes(pageA.id), "the page's own id is not exposed");
  assert.ok(!JSON.stringify(j).includes("toro"), "the client id is not exposed");

  const noFile = (await call("GET", `/public/landing-pages/${pageB.slug}`, null)).json();
  assert.equal(noFile.hasFile, false);
  assert.equal("fileName" in noFile, false);
  assert.equal(noFile.thumbnailUrl, null);

  for (const slug of ["does-not-exist", "UPPER", "a%2Fb", "x".repeat(90)]) {
    const u = await call("GET", `/public/landing-pages/${slug}`, null);
    assert.equal(u.statusCode, 404, slug);
    assert.deepEqual(u.json(), { error: "not_found" });
  }
  pageB.enabled = false;
  assert.equal((await call("GET", `/public/landing-pages/${pageB.slug}`, null)).statusCode, 404, "a disabled page is 404");
  assert.equal((await call("POST", `/public/landing-pages/${pageB.slug}/submit`, null, { firstName: "a", lastName: "b", email: "a@b.co", heardAbout: "X" })).statusCode, 404);
  pageB.enabled = true;
}

// ---------------------------------------------------------------------------
// CORS: torerone.com only, preflight handled, no credentials
// ---------------------------------------------------------------------------
{
  const pre = await call("OPTIONS", `/public/landing-pages/${pageA.slug}/submit`, null, undefined, { origin: "https://www.torerone.com", "access-control-request-method": "POST", "access-control-request-headers": "content-type" });
  assert.equal(pre.statusCode, 204);
  assert.equal(pre.headers["access-control-allow-origin"], "https://www.torerone.com");
  assert.match(String(pre.headers["access-control-allow-methods"]), /POST/);
  assert.equal(pre.headers["access-control-allow-credentials"], undefined);
  const evil = await call("OPTIONS", `/public/landing-pages/${pageA.slug}/submit`, null, undefined, { origin: "https://evil.example", "access-control-request-method": "POST" });
  assert.equal(evil.headers["access-control-allow-origin"], undefined);
  const evilGet = await call("GET", `/public/landing-pages/${pageA.slug}`, null, undefined, { origin: "https://evil.example" });
  assert.equal(evilGet.headers["access-control-allow-origin"], undefined);
  // The app's own routes keep the app's list: torerone.com is not on it.
  const appRoute = await call("GET", "/clients/toro/landing-pages", "owner", undefined, { origin: "https://torerone.com" });
  assert.equal(appRoute.headers["access-control-allow-origin"], undefined);
  const appOk = await call("GET", "/clients/toro/landing-pages", "owner", undefined, { origin: "https://app.torerone.com" });
  assert.equal(appOk.headers["access-control-allow-origin"], "https://app.torerone.com");
  assert.equal(appOk.headers["access-control-allow-credentials"], "true");
}

// ---------------------------------------------------------------------------
// The four-field submit
// ---------------------------------------------------------------------------
const submit = (slug: string, body: unknown, ip = "203.0.113.1") =>
  app.inject({ method: "POST", url: `/public/landing-pages/${slug}/submit`, payload: body as never, headers: { origin: "https://torerone.com", "x-forwarded-for": ip } });
{
  const ok = await submit(pageA.slug, {
    firstName: "Grok",
    lastName: "Test",
    email: "Tye@Mail.Example.com",
    heardAbout: "Other",
    heardAboutOther: "live test",
    utm_source: "instagram",
    utm_medium: "dm",
    utm_campaign: pageA.slug,
    kw: "system",
    website: "",
  });
  assert.equal(ok.statusCode, 201, ok.body);
  assert.equal(ok.json().ok, true);
  assert.equal(ok.json().emailStatus, "queued");
  assert.match(ok.json().downloadUrl, /^https:\/\/api\.example\.test\/files\/toro\/landing\/.+\?e=\d+&s=/);
  // L2: the thank-you download is short-lived (30 minutes, rounded up to the minute).
  const exp = Number(new URL(ok.json().downloadUrl).searchParams.get("e"));
  assert.ok(exp > Date.now() + 29 * 60_000 && exp <= Date.now() + 31 * 60_000, "instant download link lives about 30 minutes");
  assert.equal(ok.json().repeat, false);
  assert.equal(ok.json().nextStep, null);
  assert.equal(ok.headers["access-control-allow-origin"], "https://torerone.com");
  const L = leads.at(-1)!;
  assert.equal(L.landingPageId, pageA.id);
  assert.equal(L.clientId, "toro");
  assert.equal(L.email, "tye@mail.example.com");
  assert.equal(L.heardAbout, "Other");
  assert.equal(L.heardAboutOther, "live test");
  assert.equal(L.calendarPostId, "p1");
  assert.equal(L.keyword, "SYSTEM");
  assert.equal(L.platform, "instagram");
  assert.equal(L.utmSource, "instagram");
  assert.equal(L.utmMedium, "dm");
  assert.equal(L.utmCampaign, pageA.slug);
  assert.equal(L.repeat, false);
  assert.equal(L.emailStatus, "queued");

  // L2: the same email again on the same page is the same lead: one more touch, the file again, first touch kept.
  const n0 = leads.length;
  const again = await submit(pageA.slug, { firstName: "Grok", lastName: "Test", email: "TYE@mail.example.com", heardAbout: "TikTok", platform: "tiktok" }, "203.0.113.2");
  assert.equal(again.statusCode, 201);
  assert.equal(again.json().repeat, true);
  assert.equal(leads.length, n0, "no second lead");
  assert.equal(L.repeat, true);
  assert.equal(L.touchCount, 2);
  assert.equal(L.platform, "instagram", "first-touch platform kept");
  assert.equal(L.heardAboutOther, "live test", "first-touch heard-about kept");
  assert.equal(L.utmSource, "instagram");
  assert.equal(L.emailStatus, "queued", "the file goes again");
  const lt = touches.filter((t) => t.leadId === L.id);
  assert.equal(lt.length, 2, "both submits logged");
  assert.equal(lt[1]!.platform, "tiktok");
  assert.equal(lt[1]!.heardAbout, "TikTok");
  assert.equal(lt[0]!.utmCampaign, pageA.slug);

  // Invalid fields: 400 with a message per field, nothing saved.
  const count = leads.length;
  const bad = await submit(pageA.slug, { firstName: "", lastName: "x", email: "not-an-email", heardAbout: "Myspace" }, "203.0.113.3");
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, "validation");
  assert.deepEqual(Object.keys(bad.json().fields).sort(), ["email", "firstName", "heardAbout"]);
  const other = await submit(pageA.slug, { firstName: "a", lastName: "b", email: "a@b.co", heardAbout: "Other" }, "203.0.113.3");
  assert.equal(other.statusCode, 400);
  assert.deepEqual(other.json().fields, { heardAboutOther: "Tell me where you heard about me" });
  assert.equal((await submit(pageA.slug, {}, "203.0.113.3")).statusCode, 400);
  assert.equal(leads.length, count);

  // Honeypot: the same 201 a person gets, nothing saved.
  const bot = await submit(pageA.slug, { firstName: "Bot", lastName: "Bot", email: "bot@example.com", heardAbout: "X", website: "http://spam.example" }, "203.0.113.4");
  assert.equal(bot.statusCode, 201);
  assert.equal(leads.length, count);

  // No file on the page: skipped_no_file. No Resend key: not_configured.
  const nf = await submit(pageB.slug, { firstName: "A", lastName: "B", email: "ab@example.com", heardAbout: "YouTube" }, "203.0.113.5");
  assert.equal(nf.json().emailStatus, "skipped_no_file");
  assert.equal(leads.at(-1)!.emailStatus, "skipped_no_file");
  Object.assign(env, { RESEND_API_KEY: "" });
  const nc = await submit(pageA.slug, { firstName: "A", lastName: "B", email: "nc@example.com", heardAbout: "X" }, "203.0.113.5");
  assert.equal(nc.json().emailStatus, "not_configured");
  assert.match(leads.at(-1)!.emailError, /RESEND_API_KEY/);
  Object.assign(env, { RESEND_API_KEY: "re_test" });

  // Rate limit per address: the ninth try in ten minutes is 429.
  const codes: number[] = [];
  for (let i = 0; i < 9; i++) codes.push((await submit(pageA.slug, { firstName: "R", lastName: "L", email: `r${i}@example.com`, heardAbout: "X" }, "198.51.100.9")).statusCode);
  assert.deepEqual(codes.slice(0, 8), [201, 201, 201, 201, 201, 201, 201, 201]);
  assert.equal(codes[8], 429);
}

// ---------------------------------------------------------------------------
// Leads list, filters and CSV
// ---------------------------------------------------------------------------
{
  const all = (await call("GET", "/clients/toro/landing-pages/leads", "owner")).json();
  assert.ok(all.leads.length >= 11);
  assert.ok(all.keywords.includes("SYSTEM"));
  const byPage = (await call("GET", `/clients/toro/landing-pages/leads?pageId=${pageB.id}`, "owner")).json();
  assert.ok(byPage.leads.length >= 1 && byPage.leads.every((l: Row) => l.landingPageId === pageB.id));
  const byKw = (await call("GET", "/clients/toro/landing-pages/leads?keyword=guide", "owner")).json();
  assert.ok(byKw.leads.every((l: Row) => l.keyword === "GUIDE"));
  const lead = all.leads.find((l: Row) => l.heardAboutOther === "live test");
  assert.equal(lead.videoTitle, "How I Run a 50-Video System");
  assert.equal(lead.emailStatus, "queued");

  const csv = await call("GET", `/clients/toro/landing-pages/leads.csv?pageId=${pageA.id}`, "owner");
  assert.equal(csv.statusCode, 200);
  assert.match(String(csv.headers["content-type"]), /^text\/csv/);
  assert.match(String(csv.headers["content-disposition"]), /attachment; filename="leads-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.ok(csv.body.includes("Date,First name,Last name,Email,How they heard,Other,Video,Landing page,Keyword,Platform"));
  assert.ok(csv.body.includes("Grok,Test,tye@mail.example.com,Other,live test,How I Run a 50-Video System"));
  assert.ok(!csv.body.includes("ab@example.com"), "filtered to the page");
}

// ---------------------------------------------------------------------------
// L1 (item 10): Source and How they heard filters, Contacted, the fuller CSV;
// (item 8) page views counted per landing page
// ---------------------------------------------------------------------------
{
  const all = (await call("GET", "/clients/toro/landing-pages/leads", "owner")).json();
  assert.ok(Array.isArray(all.sources) && all.sources.length > 0, "the Source filter's choices");
  assert.ok(all.heard.includes("Other"), "the How they heard filter's choices");
  const src = all.sources[0] as string;
  const bySource = (await call("GET", `/clients/toro/landing-pages/leads?source=${src.toUpperCase()}`, "owner")).json();
  assert.ok(bySource.leads.length >= 1 && bySource.leads.every((l: Row) => l.platform === src || l.utmSource === src), "source is the platform or utm_source, any case");
  const byHeard = (await call("GET", "/clients/toro/landing-pages/leads?heard=Other", "owner")).json();
  assert.ok(byHeard.leads.length >= 1 && byHeard.leads.every((l: Row) => l.heardAbout === "Other"));

  const target = all.leads.find((l: Row) => l.heardAboutOther === "live test");
  assert.equal(target.contactedAt, null);
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/leads/${target.id}`, "viewer", { contacted: true })).statusCode, 403, "viewers cannot mark");
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/leads/${target.id}`, "owner", { contacted: "yes" })).statusCode, 400);
  assert.equal((await call("PATCH", "/clients/toro/landing-pages/leads/missing", "owner", { contacted: true })).statusCode, 404);
  const on = await call("PATCH", `/clients/toro/landing-pages/leads/${target.id}`, "owner", { contacted: true });
  assert.equal(on.statusCode, 200, on.body);
  const at = on.json().contactedAt;
  assert.ok(at);
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/leads/${target.id}`, "owner", { contacted: true })).json().contactedAt, at, "marking again keeps the first time");
  const listed = (await call("GET", `/clients/toro/landing-pages/leads?pageId=${pageA.id}`, "owner")).json().leads.find((l: Row) => l.id === target.id);
  assert.equal(listed.contactedAt, at);

  // A name that looks like a formula and a comma in a field, to prove the escaping.
  leads.find((l) => l.id === target.id)!.lastName = "=HYPERLINK(1)";
  touches.push({ id: "lt-last", leadId: target.id, utmSource: "youtube", utmMedium: "comment", utmCampaign: "x,y", utmContent: "SYSTEM", createdAt: new Date("2026-12-02T09:30:00Z") });
  const csv = await call("GET", `/clients/toro/landing-pages/leads.csv?pageId=${pageA.id}`, "owner");
  const lines = csv.body.replace(/^\uFEFF/, "").split("\r\n");
  const header = lines[0]!.split(",");
  for (const h of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "Email status", "Status", "First touch", "Last touch", "Last touch utm_source", "Last touch utm_campaign", "Contacted", "Contacted at"]) assert.ok(header.includes(h), `CSV has ${h}`);
  const row = lines.find((l) => l.includes("live test"))!;
  assert.ok(row.includes("'=HYPERLINK(1)"), "a formula-looking cell is neutralised");
  assert.ok(row.includes(`2026-12-02T09:30:00.000Z,youtube,comment,"x,y",SYSTEM,yes,${at}`), `last touch and Contacted columns: ${row}`);
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/leads/${target.id}`, "owner", { contacted: false })).json().contactedAt, null, "unmarked");

  // Each public JSON load is one page view for the card's clicks.
  const before = visits.reduce((n, v) => n + v.count, 0);
  await call("GET", `/public/landing-pages/${pageA.slug}`, null);
  await call("GET", `/public/landing-pages/${pageA.slug}?utm_source=youtube`, null);
  await call("GET", `/public/landing-pages/${pageA.slug}?utm_source=evil`, null);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(visits.reduce((n, v) => n + v.count, 0) - before, 3);
  assert.deepEqual([...new Set(visits.filter((v) => v.landingPageId === pageA.id).map((v) => v.source))].sort(), ["", "youtube"], "only known sources are kept");
  await call("GET", "/public/landing-pages/no-such-page", null);
  assert.equal(visits.reduce((n, v) => n + v.count, 0) - before, 3, "an unknown page counts nothing");
}

// ---------------------------------------------------------------------------
// The page alone (Workflows' keyword entry): idempotent, no keyword needed
// ---------------------------------------------------------------------------
{
  assert.equal((await call("POST", "/clients/toro/landing-pages", "viewer", { postId: "p4" })).statusCode, 403);
  const a = await call("POST", "/clients/toro/landing-pages", "owner", { postId: "p4" });
  assert.equal(a.statusCode, 201, a.body);
  assert.equal(a.json().page.keyword, null);
  assert.equal(a.json().page.slug, "video", "no name: the calendar's fallback title");
  const b = await call("POST", "/clients/toro/landing-pages", "polly", { postId: "p4", keyword: "guide" });
  assert.equal(b.statusCode, 200);
  assert.equal(b.json().page.id, a.json().page.id);
  assert.equal(b.json().page.keyword, "GUIDE");
  assert.equal((await call("POST", "/clients/toro/landing-pages", "owner", { postId: "p3" })).statusCode, 404, "another brand's video");
}

// ---------------------------------------------------------------------------
// Page settings, scan and the sender setting
// ---------------------------------------------------------------------------
{
  const off = await call("PATCH", `/clients/toro/landing-pages/${pageB.id}`, "owner", { enabled: false });
  assert.equal(off.json().page.enabled, false);
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/${pageB.id}`, "viewer", { enabled: true })).statusCode, 403);
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/${pageB.id}`, "owner", { keyword: "!!" })).statusCode, 400);
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/${pageB.id}`, "owner", { destinationUrl: "javascript:alert(1)" })).statusCode, 400);
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/missing`, "owner", { enabled: true })).statusCode, 404);

  const scan = (await call("POST", "/clients/toro/landing-pages/scan", "owner", { transcript: "DM me GUIDE, or comment PLAYBOOK below" })).json();
  assert.equal(scan.best.keyword, "PLAYBOOK");
  const stored = (await call("POST", "/clients/toro/landing-pages/scan", "viewer", { assetId: "as1" })).json();
  assert.equal(stored.best.keyword, "SYSTEM");
  const none = (await call("POST", "/clients/toro/landing-pages/scan", "owner", { assetId: "as2" })).json();
  assert.equal(none.best, null);
  assert.match(none.message, /^No comment keyword found/);

  const s0 = (await call("GET", "/clients/toro/sender-email", "owner")).json();
  assert.deepEqual(s0, { senderEmail: "tyrone@torerone.com", isDefault: true, senderName: "Tyrone Madison", senderNameIsDefault: true, replyTo: "", emailConfigured: true });
  const sBad = await call("PUT", "/clients/toro/sender-email", "owner", { senderEmail: "nope" });
  assert.equal(sBad.statusCode, 400);
  assert.deepEqual(sBad.json().fields, { senderEmail: "Enter a valid email" });
  assert.equal((await call("PUT", "/clients/toro/sender-email", "viewer", { senderEmail: "a@torerone.com" })).statusCode, 403);
  const s1 = (await call("PUT", "/clients/toro/sender-email", "owner", { senderEmail: "Hello@Torerone.com" })).json();
  assert.deepEqual(s1, { senderEmail: "hello@torerone.com", isDefault: false, senderName: "Tyrone Madison", senderNameIsDefault: true, replyTo: "", emailConfigured: true });
  assert.equal(CLIENTS[0]!.senderEmail, "hello@torerone.com");
}

// ===========================================================================
// L2 (improvements 11 to 20), on the same app, fakes and Torerone gate
// ===========================================================================
const { createHmac } = await import("node:crypto");
const { leadLinkToken } = await import("@toreroflow/db");
type Sent = { url: string; body: Row | null; auth: string | null };
const resend: Sent[] = [];
let resendAnswer: { status: number; body: unknown } = { status: 200, body: { id: "re_msg_1" } };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  resend.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null, auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null });
  if (String(url).endsWith("/domains")) return new Response(JSON.stringify({ name: "restricted_api_key" }), { status: 401 });
  if (/\/emails\/[^/]+$/.test(String(url))) return new Response(JSON.stringify({ name: "restricted_api_key" }), { status: 401 });
  return new Response(JSON.stringify(resendAnswer.body), { status: resendAnswer.status });
}) as typeof fetch;

// L2 routes: Torerone only, Polly included; viewers read but never send.
const L2_ROUTES: Array<[string, string, unknown?]> = [
  ["GET", "/clients/:c/sender-health"],
  ["POST", "/clients/:c/sender-email/test", {}],
  ["GET", "/clients/:c/sender-email/tests"],
  ["GET", `/clients/:c/landing-pages/leads/${leads[0]!.id}/touches`],
  ["PUT", "/clients/:c/sender-email", { senderName: "Someone" }],
  ["PATCH", `/clients/:c/landing-pages/${pageA.id}`, { nextStepLabel: "x", nextStepUrl: "https://x.co" }],
];
for (const brand of ["dud", "caleb"]) {
  for (const who of ["owner", "polly"] as const) {
    for (const [method, url, body] of L2_ROUTES) {
      const r = await call(method, url.replace(":c", brand), who, body);
      assert.equal(r.statusCode, 403, `L2 ${who} ${method} ${url} on ${brand}: ${r.statusCode}`);
      assert.equal(r.json().reason, "torerone_only");
    }
  }
}
assert.equal(resend.length, 0, "no email or DNS-provider call for another brand");
assert.equal(CLIENTS.find((c) => c.id === "dud")!.senderName, null);

// ---------------------------------------------------------------------------
// 13. From name + Reply-To beside the sender address
// ---------------------------------------------------------------------------
{
  const a = await call("PUT", "/clients/toro/sender-email", "owner", { senderName: "Tyrone at Torerone" });
  assert.equal(a.statusCode, 200, a.body);
  assert.deepEqual(a.json(), { senderEmail: "hello@torerone.com", isDefault: false, senderName: "Tyrone at Torerone", senderNameIsDefault: false, replyTo: "", emailConfigured: true });
  const b = (await call("PUT", "/clients/toro/sender-email", "owner", { replyTo: "Tye@Mail.Grokbot.com" })).json();
  assert.equal(b.replyTo, "tye@mail.grokbot.com");
  assert.equal(b.senderName, "Tyrone at Torerone", "saving one field keeps the others");
  assert.equal((await call("PUT", "/clients/toro/sender-email", "owner", { replyTo: "nope" })).statusCode, 400);
  assert.deepEqual((await call("PUT", "/clients/toro/sender-email", "owner", { senderName: "A\r\nBcc: x@y.z" })).json().fields, { senderName: "Letters, spaces and simple punctuation only" });
  assert.equal((await call("PUT", "/clients/toro/sender-email", "viewer", { senderName: "x" })).statusCode, 403);
  assert.equal((await call("GET", "/clients/toro/sender-email", "viewer")).json().senderName, "Tyrone at Torerone", "a viewer reads it");
}

// ---------------------------------------------------------------------------
// 11. Sender health: SPF, DKIM, DMARC from DNS, cached, Recheck
// ---------------------------------------------------------------------------
{
  let lookups = 0;
  const zone: Record<string, string[]> = {
    "send.torerone.com": ["v=spf1 include:amazonses.com ~all"],
    "resend._domainkey.torerone.com": ["p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDdKBeRf0z6YVPlMe0FfV8go1vNCSblR0Fl"],
    "_dmarc.torerone.com": ["v=DMARC1; p=none;"],
  };
  healthDeps.resolveTxt = async (host: string) => {
    lookups++;
    if (!zone[host]) throw Object.assign(new Error("ENODATA"), { code: "ENODATA" });
    return zone[host]!.map((t) => [t]);
  };
  healthDeps.resolveMx = async (host: string) => (host === "send.torerone.com" ? [{ exchange: "feedback-smtp.us-east-1.amazonses.com" }] : []);
  const h = await call("GET", "/clients/toro/sender-health", "viewer");
  assert.equal(h.statusCode, 200, h.body);
  const H = h.json();
  assert.equal(H.domain, "torerone.com", "the sender's domain (hello@torerone.com)");
  assert.deepEqual(H.rows.map((r: Row) => [r.label, r.ok]), [["SPF", true], ["DKIM", true], ["DMARC", true]]);
  assert.equal(H.allOk, true);
  assert.equal(H.cached, false);
  assert.match(H.provider.note, /can only send/, "a send-only key says so instead of guessing");
  const n = lookups;
  assert.equal((await call("GET", "/clients/toro/sender-health", "owner")).json().cached, true, "cached");
  assert.equal(lookups, n, "no DNS for a cached answer");
  delete zone["_dmarc.torerone.com"];
  const re = (await call("GET", "/clients/toro/sender-health?refresh=1", "owner")).json();
  assert.equal(re.cached, false, "Recheck skips the cache");
  assert.ok(lookups > n);
  const dmarc = re.rows.find((r: Row) => r.key === "dmarc");
  assert.equal(dmarc.ok, false);
  assert.deepEqual(dmarc.fix, { host: "_dmarc.torerone.com", type: "TXT", value: "v=DMARC1; p=none;" });
  assert.equal(re.allOk, false);
}

// ---------------------------------------------------------------------------
// 12. Send test email through the real send path, rate limited
// ---------------------------------------------------------------------------
{
  resend.length = 0;
  const t = await call("POST", "/clients/toro/sender-email/test", "owner", {});
  assert.equal(t.statusCode, 201, t.body);
  const T = t.json().send;
  assert.equal(T.to, "tye@mail.grokbot.com", "default recipient, a different domain from the sender");
  assert.equal(T.status, "accepted");
  assert.equal(T.providerId, "re_msg_1");
  assert.equal(T.from, "hello@torerone.com");
  assert.equal(T.fromName, "Tyrone at Torerone");
  assert.equal(T.replyTo, "tye@mail.grokbot.com");
  const body = resend[0]!.body!;
  assert.equal(resend[0]!.url, "https://api.resend.com/emails");
  assert.equal(body.from, '"Tyrone at Torerone" <hello@torerone.com>', "the saved From name and sender, read at send time");
  assert.equal(body.reply_to, "tye@mail.grokbot.com");
  assert.deepEqual(body.to, ["tye@mail.grokbot.com"]);
  assert.equal(resend[0]!.auth, "Bearer re_test");
  // Changed values take effect on the next send.
  await call("PUT", "/clients/toro/sender-email", "owner", { senderName: "", replyTo: "" });
  await call("POST", "/clients/toro/sender-email/test", "owner", { to: "tye@mail.grokbot.com" });
  assert.equal(resend.at(-1)!.body!.from, '"Tyrone Madison" <hello@torerone.com>');
  assert.equal(resend.at(-1)!.body!.reply_to, undefined);
  // Resend refuses: the answer says failed, with Resend's words.
  resendAnswer = { status: 403, body: { message: "The torerone.com domain is not verified." } };
  const f = (await call("POST", "/clients/toro/sender-email/test", "owner", {})).json().send;
  assert.equal(f.status, "failed");
  assert.match(f.error, /not verified/);
  resendAnswer = { status: 200, body: { id: "re_msg_2" } };
  assert.equal((await call("POST", "/clients/toro/sender-email/test", "owner", { to: "not-an-email" })).statusCode, 400);
  assert.equal((await call("POST", "/clients/toro/sender-email/test", "viewer", {})).statusCode, 403, "viewers cannot send");
  // Five an hour per brand.
  const codes: number[] = [];
  for (let i = 0; i < 3; i++) codes.push((await call("POST", "/clients/toro/sender-email/test", "owner", {})).statusCode);
  assert.deepEqual(codes, [201, 201, 429]);
  // The list, newest first; refresh asks Resend's status API (a send-only key cannot read it: said plainly).
  const list = (await call("GET", "/clients/toro/sender-email/tests?refresh=1", "viewer")).json();
  assert.equal(list.sends.length, 5);
  assert.equal(list.sends[0].providerId, "re_msg_2");
  assert.match(list.note, /can only send/);
  assert.equal(list.webhook, false);
}

// ---------------------------------------------------------------------------
// 20. The thank-you next step, per page (Torerone only)
// ---------------------------------------------------------------------------
{
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/${pageA.id}`, "owner", { nextStepLabel: "Book a call" })).statusCode, 400, "label without a link");
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/${pageA.id}`, "owner", { nextStepLabel: "Go", nextStepUrl: "javascript:alert(1)" })).statusCode, 400);
  assert.equal((await call("PATCH", `/clients/toro/landing-pages/${pageA.id}`, "viewer", { nextStepLabel: "Go", nextStepUrl: "https://torerone.com" })).statusCode, 403);
  const set = await call("PATCH", `/clients/toro/landing-pages/${pageA.id}`, "owner", { nextStepLabel: "Book a free call", nextStepUrl: "https://torerone.com/#contact" });
  assert.equal(set.statusCode, 200, set.body);
  assert.deepEqual(set.json().page.nextStep, { label: "Book a free call", url: "https://torerone.com/#contact" });
  assert.deepEqual((await call("GET", `/public/landing-pages/${pageA.slug}`, null)).json().nextStep, { label: "Book a free call", url: "https://torerone.com/#contact" });
  // 14. The page's Copy choices: one tracked link per source, all four utm fields.
  const tl = set.json().page.trackedLinks;
  assert.deepEqual(Object.keys(tl), ["youtube", "instagram", "tiktok", "x", "linkedin"]);
  assert.equal(tl.youtube, `https://torerone.com/v/${pageA.slug}?kw=SYSTEM&utm_source=youtube&utm_medium=comment&utm_campaign=${pageA.slug}&utm_content=SYSTEM`);
  assert.match(tl.instagram, /utm_medium=dm/);
}

// ---------------------------------------------------------------------------
// 14 + 15. UTM on the lead (first touch) and on each touch; upsert by lower-cased email
// ---------------------------------------------------------------------------
let gLead: Row;
{
  const before = leads.length;
  const a = await submit(pageA.slug, { firstName: "Grok", lastName: "Test", email: "tye@mail.grokbot.com", heardAbout: "YouTube", utm_source: "youtube", utm_medium: "comment", utm_campaign: pageA.slug, utm_content: "SYSTEM", kw: "SYSTEM" }, "192.0.2.10");
  assert.equal(a.statusCode, 201, a.body);
  assert.deepEqual(a.json().nextStep, { label: "Book a free call", url: "https://torerone.com/#contact" }, "the submit answer carries the next step");
  const b = await app.inject({
    method: "POST",
    url: `/public/landing-pages/${pageA.slug}/submit`,
    payload: { firstName: "Grok", lastName: "Test", email: " TYE@mail.grokbot.com ", heardAbout: "Friend / Referral", utm_source: "linkedin", utm_medium: "comment", utm_campaign: pageA.slug, utm_content: "SYSTEM" },
    headers: { origin: "https://torerone.com", "x-forwarded-for": "192.0.2.11", "user-agent": "Mozilla/5.0 (Grok test)" },
  });
  assert.equal(b.statusCode, 201, b.body);
  assert.equal(b.json().repeat, true);
  assert.equal(leads.length, before + 1, "one lead for both submits");
  gLead = leads.find((l) => l.email === "tye@mail.grokbot.com")!;
  assert.equal(gLead.touchCount, 2);
  assert.equal(gLead.utmSource, "youtube", "first touch kept");
  assert.equal(gLead.utmMedium, "comment");
  assert.equal(gLead.utmCampaign, pageA.slug);
  assert.equal(gLead.utmContent, "SYSTEM");
  assert.equal(gLead.heardAbout, "YouTube");
  const gt = touches.filter((t) => t.leadId === gLead.id);
  assert.equal(gt.length, 2);
  assert.equal(gt[1]!.utmSource, "linkedin", "each touch has its own UTM");
  assert.equal(gt[1]!.heardAbout, "Friend", "K1's old label is stored as the new one");
  assert.match(gt[1]!.uaHash, /^[0-9a-f]{16}$/, "user agent hashed");
  assert.ok(!JSON.stringify(gt).includes("Mozilla"), "never the raw user agent");
  assert.equal(gt[0]!.slug, pageA.slug);
  const view = (await call("GET", `/clients/toro/landing-pages/leads?pageId=${pageA.id}`, "viewer")).json().leads.find((l: Row) => l.id === gLead.id);
  assert.equal(view.touchCount, 2);
  assert.equal(view.state, "unverified");
  assert.equal(view.utmContent, "SYSTEM");
  const tv = (await call("GET", `/clients/toro/landing-pages/leads/${gLead.id}/touches`, "viewer")).json().touches;
  assert.equal(tv.length, 2);
  assert.equal(tv[0].utmSource, "linkedin", "newest first");
  assert.equal((await call("GET", "/clients/toro/landing-pages/leads/missing/touches", "owner")).statusCode, 404);
}

// ---------------------------------------------------------------------------
// 16. Verified by the email link: the tracked redirect
// ---------------------------------------------------------------------------
{
  const tok = leadLinkToken(gLead.id, "verify", env.JWT_SECRET);
  const v = await call("GET", `/public/leads/verify?t=${encodeURIComponent(tok)}`, null);
  assert.equal(v.statusCode, 302);
  assert.match(String(v.headers.location), /^https:\/\/api\.example\.test\/files\/toro\/landing\/.+\?e=\d+&s=/, "then the file");
  assert.ok(gLead.verifiedAt instanceof Date, "marked Verified");
  const firstAt = gLead.verifiedAt;
  await call("GET", `/public/leads/verify?t=${encodeURIComponent(tok)}`, null);
  assert.equal(gLead.verifiedAt, firstAt, "the first click is the verified time");
  assert.equal((await call("GET", `/public/leads/verify?t=${gLead.id}.forged`, null)).statusCode, 404);
  assert.equal((await call("GET", `/public/leads/verify?t=${encodeURIComponent(leadLinkToken(gLead.id, "unsub", env.JWT_SECRET))}`, null)).statusCode, 404, "an unsubscribe token cannot verify");
  const view = (await call("GET", `/clients/toro/landing-pages/leads?pageId=${pageA.id}`, "owner")).json().leads.find((l: Row) => l.id === gLead.id);
  assert.equal(view.state, "verified");
}

// ---------------------------------------------------------------------------
// 18. Unsubscribe: GET page (changes nothing), POST and one-click POST
// ---------------------------------------------------------------------------
{
  const tok = encodeURIComponent(leadLinkToken(gLead.id, "unsub", env.JWT_SECRET));
  const g = await call("GET", `/public/unsubscribe?t=${tok}`, null);
  assert.equal(g.statusCode, 200);
  assert.match(String(g.headers["content-type"]), /text\/html/);
  assert.match(g.body, /<form method="post" action="\/public\/unsubscribe\?t=/);
  assert.match(g.body, /t\*\*\*e@mail\.grokbot\.com/, "the address masked");
  assert.match(String(g.headers["content-security-policy"]), /default-src 'none'/);
  assert.equal(gLead.unsubscribedAt, null, "opening the link changes nothing (mail scanners open links)");
  // Same address on another Torerone page: one person, one choice.
  pageB.enabled = true;
  const other = await submit(pageB.slug, { firstName: "Grok", lastName: "Test", email: "tye@mail.grokbot.com", heardAbout: "YouTube" }, "192.0.2.12");
  assert.equal(other.statusCode, 201);
  const oneClick = await app.inject({ method: "POST", url: `/public/unsubscribe?t=${tok}`, payload: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } });
  assert.equal(oneClick.statusCode, 200, oneClick.body);
  assert.match(oneClick.body, /You are unsubscribed/);
  assert.ok(leads.filter((l) => l.email === "tye@mail.grokbot.com" && l.clientId === "toro").every((l) => l.unsubscribedAt instanceof Date), "every Torerone row of that address");
  assert.equal((await call("POST", `/public/unsubscribe?t=${gLead.id}.nope`, null)).statusCode, 404);
  const view = (await call("GET", `/clients/toro/landing-pages/leads?pageId=${pageA.id}`, "owner")).json().leads.find((l: Row) => l.id === gLead.id);
  assert.equal(view.state, "unsubscribed");
  // Resubmitting still delivers the requested file.
  const again = await submit(pageA.slug, { firstName: "Grok", lastName: "Test", email: "tye@mail.grokbot.com", heardAbout: "YouTube" }, "192.0.2.13");
  assert.equal(again.json().emailStatus, "queued");
  assert.equal(gLead.emailStatus, "queued");
  assert.ok((gLead.unsubscribedAt as unknown) instanceof Date, "still unsubscribed from anything else");
}

// Torerone only on the public lead links: a token for another brand's lead is 403.
{
  pages.push({ id: "lp-dud", clientId: "dud", slug: "dud-page", enabled: true, fileKey: null, destinationUrl: "https://example.com", title: "Dud" });
  leads.push({ id: "ld-dud", landingPageId: "lp-dud", clientId: "dud", email: "x@example.com", verifiedAt: null, unsubscribedAt: null });
  assert.equal((await call("GET", `/public/leads/verify?t=${encodeURIComponent(leadLinkToken("ld-dud", "verify", env.JWT_SECRET))}`, null)).statusCode, 403);
  assert.equal((await call("GET", `/public/unsubscribe?t=${encodeURIComponent(leadLinkToken("ld-dud", "unsub", env.JWT_SECRET))}`, null)).statusCode, 403);
  assert.equal((await call("POST", `/public/unsubscribe?t=${encodeURIComponent(leadLinkToken("ld-dud", "unsub", env.JWT_SECRET))}`, null)).statusCode, 403);
  assert.equal(leads.find((l) => l.id === "ld-dud")!.verifiedAt, null);
  assert.equal(leads.find((l) => l.id === "ld-dud")!.unsubscribedAt, null);
}

// ---------------------------------------------------------------------------
// 12 + 16. The Resend webhook: dark until its secret is set; signed events land
// ---------------------------------------------------------------------------
{
  const hook = (payload: string, headers: Record<string, string> = {}) => app.inject({ method: "POST", url: "/webhooks/resend", payload, headers: { "content-type": "application/json", ...headers } });
  const dark = await hook("{}");
  assert.equal(dark.statusCode, 503);
  assert.match(dark.json().reason, /RESEND_WEBHOOK_SECRET/);
  const secretBytes = Buffer.from("l2-webhook-secret-bytes-0123456789");
  Object.assign(env, { RESEND_WEBHOOK_SECRET: `whsec_${secretBytes.toString("base64")}` });
  const signed = (type: string, emailId: string, ts = Math.floor(Date.now() / 1000)) => {
    const body = JSON.stringify({ type, created_at: new Date().toISOString(), data: { email_id: emailId } });
    const id = `msg_${type}_${emailId}`;
    const sig = createHmac("sha256", secretBytes).update(`${id}.${ts}.${body}`).digest("base64");
    return hook(body, { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": `v1,${sig}` });
  };
  assert.equal((await hook('{"type":"email.delivered"}', { "svix-id": "a", "svix-timestamp": String(Math.floor(Date.now() / 1000)), "svix-signature": "v1,bad" })).statusCode, 401);
  assert.equal((await signed("email.delivered", "re_msg_2", Math.floor(Date.now() / 1000) - 3600)).statusCode, 401, "an old capture cannot replay");
  // A test email: delivered shows on the Settings list.
  assert.equal((await signed("email.delivered", "re_msg_2")).statusCode, 200);
  assert.equal(emailSends.find((e) => e.providerId === "re_msg_2")!.delivery, "delivered");
  // A lead email: delivered, then opened, then a complaint unsubscribes.
  const lead2 = leads.find((l) => l.email === "ab@example.com")!;
  emailSends.push({ id: "es-lead", clientId: "toro", kind: "lead_file", leadId: lead2.id, providerId: "re_lead_1", delivery: null });
  lead2.emailMessageId = "re_lead_1";
  await signed("email.delivered", "re_lead_1");
  assert.equal(lead2.emailDelivery, "delivered");
  await signed("email.opened", "re_lead_1");
  assert.ok(lead2.openedAt instanceof Date, "opens recorded when the provider reports them");
  assert.equal(lead2.emailDelivery, "delivered", "an open does not hide the delivery");
  await signed("email.complained", "re_lead_1");
  assert.equal(lead2.emailDelivery, "complained");
  assert.ok(lead2.unsubscribedAt instanceof Date, "a spam complaint unsubscribes");
  // Unknown ids and another brand's sends are ignored.
  assert.equal((await signed("email.delivered", "re_unknown")).json().ignored, true);
  emailSends.push({ id: "es-dud", clientId: "dud", kind: "test", providerId: "re_dud", delivery: null });
  assert.equal((await signed("email.delivered", "re_dud")).json().ignored, true);
  assert.equal(emailSends.find((e) => e.id === "es-dud")!.delivery, null);
  Object.assign(env, { RESEND_WEBHOOK_SECRET: "" });
}

// ===========================================================================
// LD1: the linked calendar video on each page, and deleting a page
// ===========================================================================
{
  const { writeFileSync, mkdirSync } = await import("node:fs");
  POSTS.push({ id: "p9", clientId: "toro", mediaAssetId: "as1", deletedAt: new Date(), createdAt: new Date(14) });
  POSTS.find((x) => x.id === "p2")!.status = "scheduled";
  TARGETS.push({ postId: "p2", platform: "instagram", publishedAt: null, scheduledAt: new Date("2026-12-10T15:00:00Z") });
  TARGETS.push({ postId: "p2", platform: "tiktok", publishedAt: null, scheduledAt: new Date("2026-12-09T15:00:00Z") });
  const mk = (id: string, extra: Row) =>
    pages.push({ id, clientId: "toro", slug: id, title: `Page ${id}`, keyword: "GUIDE", enabled: true, thumbKey: null, destinationUrl: null, fileKey: null, fileName: null, fileSize: null, fileType: null, nextStepLabel: null, nextStepUrl: null, createdAt: new Date(), updatedAt: new Date(), calendarPostId: null, ...extra });
  const fileKey = "toro/landing/ld-a/file-x.pdf";
  mkdirSync(path.join(storage, "toro/landing/ld-a"), { recursive: true });
  writeFileSync(path.join(storage, fileKey), "%PDF-1.4 sample");
  mk("ld-a", { title: "Delete me", calendarPostId: "p2", fileKey, fileName: "guide.pdf", fileSize: 15, fileType: "application/pdf" });
  mk("ld-b", { calendarPostId: null });
  mk("ld-c", { calendarPostId: "p9", fileKey: "toro/landing/ld-c/file-gone.pdf" });
  mk("ld-x", { calendarPostId: "p3" });

  // The list: one post query for every page; linked, unlinked, deleted post, another brand's post.
  postFindMany = 0;
  const list = await call("GET", "/clients/toro/landing-pages", "viewer");
  assert.equal(list.statusCode, 200);
  assert.equal(postFindMany, 1, "one query for the linked videos");
  const byId = (id: string) => (list.json().pages as Row[]).find((x) => x.id === id)!;
  assert.deepEqual(byId("ld-a").video, {
    id: "p2",
    title: "Quiet video",
    thumbUrl: byId("ld-a").video.thumbUrl,
    status: "scheduled",
    scheduledAt: "2026-12-09T15:00:00.000Z",
    publishedAt: null,
    platforms: ["instagram", "tiktok"],
  });
  assert.match(byId("ld-a").video.thumbUrl, /^\/files\/toro\/as2\/thumb\.jpg\?/, "the calendar's thumbnail");
  assert.equal(byId("ld-b").video, null, "not linked");
  assert.equal(byId("ld-c").video, null, "the linked post was deleted");
  assert.equal(byId("ld-x").video, null, "another brand's post never shows");
  assert.equal(byId(pageA.id).video.platforms.join(","), "instagram,youtube");
  assert.equal(byId(pageA.id).video.publishedAt, "2026-12-03T12:00:00.000Z");
  for (let i = 0; i < 20; i++) mk(`ld-many-${i}`, { calendarPostId: i % 2 ? "p1" : null });
  postFindMany = 0;
  await call("GET", "/clients/toro/landing-pages", "owner");
  assert.equal(postFindMany, 1, "still one query with 20 more pages");
  pages.splice(pages.findIndex((x) => x.id === "ld-many-0"), 20);
  // Single-page answers carry it too (the card keeps its video after a save).
  assert.equal((await call("PATCH", "/clients/toro/landing-pages/ld-a", "owner", { nextStepLabel: "", nextStepUrl: "" })).json().page.video.id, "p2");
  assert.equal((await call("GET", "/clients/toro/landing-pages/ld-b", "owner")).json().page.video, null);

  // What hangs off ld-a: two leads (one email still queued) with touches, views, rules on its video.
  leads.push({ id: "ld-l1", landingPageId: "ld-a", clientId: "toro", firstName: "Sam", lastName: "Sample", email: "sam@example.test", heardAbout: "YouTube", heardAboutOther: null, keyword: "GUIDE", platform: "youtube", utmSource: "youtube", repeat: false, touchCount: 1, lastTouchAt: new Date(), emailStatus: "queued", emailError: null, emailSentAt: null, verifiedAt: null, openedAt: null, unsubscribedAt: null, contactedAt: null, createdAt: new Date(), updatedAt: new Date() });
  leads.push({ id: "ld-l2", landingPageId: "ld-a", clientId: "toro", firstName: "Ari", lastName: "Example", email: "ari@example.test", heardAbout: "Instagram", heardAboutOther: null, keyword: "GUIDE", platform: "instagram", utmSource: "instagram", repeat: false, touchCount: 2, lastTouchAt: new Date(), emailStatus: "sent", emailError: null, emailSentAt: new Date(), verifiedAt: null, openedAt: null, unsubscribedAt: null, contactedAt: null, createdAt: new Date(), updatedAt: new Date() });
  touches.push({ id: "ld-t1", leadId: "ld-l1", landingPageId: "ld-a", slug: "ld-a", createdAt: new Date() }, { id: "ld-t2", leadId: "ld-l2", landingPageId: "ld-a", slug: "ld-a", createdAt: new Date() });
  visits.push({ landingPageId: "ld-a", day: "2026-12-01", source: "", count: 3 }, { landingPageId: "ld-a", day: "2026-12-02", source: "youtube", count: 2 }, { landingPageId: "ld-b", day: "2026-12-02", source: "", count: 7 });
  const rule = (id: string, extra: Row) => rules.push({ id, clientId: "toro", linkedPostId: "p2", status: "live", deletedAt: null, autoPausedAt: null, pauseReason: null, published: { steps: [{ type: "message", text: "Here you go: {form_link}", button: null }] }, ...extra });
  rule("r-form", {});
  rule("r-reply", { published: { steps: [{ type: "message", text: "Thanks!", button: null }], publicReplyOn: true, publicReplies: ["Form: {form_link}"] } });
  rule("r-plain", { published: { steps: [{ type: "message", text: "Thanks for the comment!", button: null }] } });
  rule("r-other", { linkedPostId: "p1" });
  rule("r-draft", { status: "draft" });
  rule("r-dud", { clientId: "dud" });

  // Who may: viewers 403, other brands 403 (Polly too), another brand's page id 404 and untouched.
  const v = await call("DELETE", "/clients/toro/landing-pages/ld-a", "viewer");
  assert.equal(v.statusCode, 403);
  assert.equal(v.json().reason, "viewer_read_only");
  for (const who of ["owner", "polly"] as const) {
    const d = await call("DELETE", "/clients/dud/landing-pages/lp-dud", who);
    assert.equal(d.statusCode, 403, who);
    assert.equal(d.json().reason, "torerone_only");
  }
  const cross = await call("DELETE", "/clients/toro/landing-pages/lp-dud", "owner");
  assert.equal(cross.statusCode, 404);
  assert.deepEqual(cross.json(), { error: "landing page not found" }, "says nothing about the other brand's page");
  assert.ok(pages.some((x) => x.id === "lp-dud") && pages.some((x) => x.id === "ld-a"), "nothing deleted yet");
  assert.equal((await call("DELETE", "/clients/toro/landing-pages/never-was", "owner")).statusCode, 404);

  // The owner deletes ld-a.
  const del = await call("DELETE", "/clients/toro/landing-pages/ld-a", "owner");
  assert.equal(del.statusCode, 200, del.body);
  assert.deepEqual(del.json(), { deleted: true, pageId: "ld-a", slug: "ld-a", title: "Delete me", leadsKept: 2, emailsSkipped: 1, rulesPaused: 2, visitsRemoved: 5, fileRemoved: true });
  assert.ok(!pages.some((x) => x.id === "ld-a"));
  assert.ok(!existsSync(path.join(storage, fileKey)), "the file is gone from storage");
  assert.ok(!existsSync(path.join(storage, "toro/landing/ld-a")), "and its folder");
  // Leads kept: page link null, title and slug copied; the queued email skipped; touches kept.
  for (const id of ["ld-l1", "ld-l2"]) {
    const l = leads.find((x) => x.id === id)!;
    assert.equal(l.landingPageId, null, id);
    assert.equal(l.pageTitle, "Delete me");
    assert.equal(l.pageSlug, "ld-a");
  }
  assert.equal(leads.find((x) => x.id === "ld-l1")!.emailStatus, "skipped_no_file");
  assert.equal(leads.find((x) => x.id === "ld-l2")!.emailStatus, "sent", "a sent email stays sent");
  assert.equal(touches.filter((t) => t.landingPageId === "ld-a").length, 2, "touches kept");
  assert.equal(visits.filter((x) => x.landingPageId === "ld-a").length, 0, "its views went with it");
  assert.equal(visits.filter((x) => x.landingPageId === "ld-b").length, 1, "other pages' views stay");
  // Rules: the two whose message needs {form_link} paused with the reason; the rest untouched.
  const st = (id: string) => rules.find((r) => r.id === id)!;
  for (const id of ["r-form", "r-reply"]) {
    assert.equal(st(id).status, "paused", id);
    assert.match(st(id).pauseReason, /landing page was deleted/);
    assert.ok(st(id).autoPausedAt instanceof Date);
  }
  for (const id of ["r-plain", "r-other", "r-dud"]) assert.equal(st(id).status, "live", id);
  assert.equal(st("r-draft").status, "draft");

  // A second delete is 404; the public page is the unknown-slug 404, CORS and all.
  assert.equal((await call("DELETE", "/clients/toro/landing-pages/ld-a", "owner")).statusCode, 404);
  const origin = { origin: "https://torerone.com" };
  const gone = await call("GET", "/public/landing-pages/ld-a", null, undefined, origin);
  const never = await call("GET", "/public/landing-pages/never-was", null, undefined, origin);
  assert.equal(gone.statusCode, 404);
  assert.deepEqual(gone.json(), never.json());
  assert.equal(gone.headers["access-control-allow-origin"], never.headers["access-control-allow-origin"]);
  assert.equal(gone.headers["access-control-allow-origin"], "https://torerone.com");
  assert.equal((await call("POST", "/public/landing-pages/ld-a/submit", null, { firstName: "A", lastName: "B", email: "a@example.test", heardAbout: "YouTube" }, origin)).statusCode, 404);

  // The kept leads still list, filter and export under the page's name.
  const ll = (await call("GET", "/clients/toro/landing-pages/leads", "viewer")).json();
  const kept = (ll.leads as Row[]).filter((l) => l.slug === "ld-a");
  assert.equal(kept.length, 2);
  assert.ok(kept.every((l) => l.videoTitle === "Delete me" && l.pageDeleted === true && l.landingPageId === null));
  assert.equal((await call("GET", "/clients/toro/landing-pages/leads?keyword=GUIDE", "owner")).statusCode, 200);
  const csv = await call("GET", "/clients/toro/landing-pages/leads.csv", "owner");
  assert.equal(csv.statusCode, 200);
  assert.ok(csv.body.includes("Delete me") && csv.body.includes("sam@example.test"));
  assert.equal((await call("PATCH", "/clients/toro/landing-pages/leads/ld-l2", "owner", { contacted: true })).statusCode, 200, "Contacted still works");
  assert.equal((await call("GET", "/clients/toro/landing-pages/leads/ld-l2/touches", "owner")).json().touches.length, 1);
  // Their email links still answer: the file is gone (410), unsubscribe works.
  const verify = await call("GET", `/public/leads/verify?t=${encodeURIComponent(leadLinkToken("ld-l2", "verify", env.JWT_SECRET))}`, null);
  assert.equal(verify.statusCode, 410);
  assert.ok(leads.find((x) => x.id === "ld-l2")!.verifiedAt instanceof Date);
  assert.equal((await call("POST", `/public/unsubscribe?t=${encodeURIComponent(leadLinkToken("ld-l2", "unsub", env.JWT_SECRET))}`, null)).statusCode, 200);

  // Polly may delete; no file: fileRemoved false. A file already missing from storage: still 200.
  const b = await call("DELETE", "/clients/toro/landing-pages/ld-b", "polly");
  assert.equal(b.statusCode, 200);
  assert.equal(b.json().fileRemoved, false);
  assert.equal(b.json().visitsRemoved, 7);
  const c = await call("DELETE", "/clients/toro/landing-pages/ld-c", "owner");
  assert.equal(c.statusCode, 200, "a missing file never fails the delete");
  assert.equal(c.json().fileRemoved, false);
  assert.equal(c.json().rulesPaused, 0);

  // Two deletes at once: one 200, one 404, never a 500.
  const both = await Promise.all([call("DELETE", "/clients/toro/landing-pages/ld-x", "owner"), call("DELETE", "/clients/toro/landing-pages/ld-x", "polly")]);
  assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 404]);
  assert.ok(!pages.some((x) => x.id === "ld-x"));
  // The list no longer has any of them.
  const after = (await call("GET", "/clients/toro/landing-pages", "owner")).json().pages as Row[];
  assert.ok(!after.some((x) => ["ld-a", "ld-b", "ld-c", "ld-x"].includes(x.id)));
}

globalThis.fetch = realFetch;
await app.close();
console.log("landingPages.check: ok");

