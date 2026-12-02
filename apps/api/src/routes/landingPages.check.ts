// Landing pages and leads (K1), the API half, through the real auth hook, the
// Torerone gate, the routes and the CORS rules, with Prisma faked in memory:
// Torerone only (every management route 403 for Dud Rents and Caleb, Polly
// included), viewers read but never write, the one-click is idempotent and
// refuses without a comment keyword, the file attach/replace/remove, the
// public JSON (200, 404, no extra ids), the four-field submit (valid, invalid,
// Other, honeypot, rate limit, email status) and torerone.com-only CORS.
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
const { landingPageRoutes, publicLandingRoutes, pickKeyword } = await import("./landingPages");
Object.assign(env, { STORAGE_DIR: storage, PUBLIC_API_URL: "https://api.example.test", LANDING_PAGE_BASE_URL: "https://torerone.com", RESEND_API_KEY: "re_test", IS_PRODUCTION: true, ALLOWED_ORIGINS: ["https://app.torerone.com"] });

type Row = Record<string, any>;
let n = 0;
const nid = (p: string) => `${p}${++n}`;
const CLIENTS: Row[] = [
  { id: "toro", agencyId: "A", name: "Torerone", deletedAt: null, senderEmail: null },
  { id: "dud", agencyId: "A", name: "Dud Rents", deletedAt: null, senderEmail: null },
  { id: "caleb", agencyId: "A", name: "Caleb", deletedAt: null, senderEmail: null },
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
const buckets = new Map<string, number>();

const pick = <T extends Row>(row: T, select?: Row) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row);
function matches(row: Row, where: Row = {}): boolean {
  for (const [k, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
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
});
fake("landingLead", {
  findFirst: async ({ where }: Row) => leads.find((l) => matches(l, where)) ?? null,
  findMany: async ({ where, distinct, include }: Row) => {
    let rows = leads.filter((l) => matches(l, where));
    if (distinct) rows = [...new Map(rows.map((r) => [r.keyword, r])).values()];
    return rows.map((l) => (include?.page ? { ...l, page: pages.find((p) => p.id === l.landingPageId) } : l));
  },
  create: async ({ data }: Row) => {
    const row = { id: nid("ld"), createdAt: new Date(), updatedAt: new Date(), emailSentAt: null, emailError: null, ...data };
    leads.push(row);
    return { id: row.id };
  },
});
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
  assert.deepEqual(Object.keys(j).sort(), ["fileName", "form", "hasFile", "keyword", "slug", "thumbnailUrl", "title", "video"]);
  assert.deepEqual(Object.keys(j.video).sort(), ["calendarPostId", "platforms", "publishedAt"]);
  assert.equal(j.title, "How I Run a 50-Video System");
  assert.equal(j.keyword, "SYSTEM");
  assert.deepEqual(j.video.platforms, ["instagram", "youtube"]);
  assert.equal(j.video.publishedAt, "2026-12-03T12:00:00.000Z");
  assert.deepEqual(j.form.fields, ["firstName", "lastName", "email", "heardAbout"]);
  assert.deepEqual(j.form.heardAboutOptions, ["Instagram", "TikTok", "YouTube", "X", "LinkedIn", "Friend / Referral", "Other"]);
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

  // The same email again on the same page: saved and flagged as a repeat.
  await submit(pageA.slug, { firstName: "Grok", lastName: "Test", email: "tye@mail.example.com", heardAbout: "TikTok", platform: "tiktok" }, "203.0.113.2");
  assert.equal(leads.at(-1)!.repeat, true);
  assert.equal(leads.at(-1)!.platform, "tiktok");
  assert.equal(leads.at(-1)!.heardAboutOther, null);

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
  assert.ok(all.leads.length >= 12);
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
  assert.deepEqual(s0, { senderEmail: "tyrone@torerone.com", isDefault: true, emailConfigured: true });
  const sBad = await call("PUT", "/clients/toro/sender-email", "owner", { senderEmail: "nope" });
  assert.equal(sBad.statusCode, 400);
  assert.deepEqual(sBad.json().fields, { senderEmail: "Enter a valid email" });
  assert.equal((await call("PUT", "/clients/toro/sender-email", "viewer", { senderEmail: "a@torerone.com" })).statusCode, 403);
  const s1 = (await call("PUT", "/clients/toro/sender-email", "owner", { senderEmail: "Hello@Torerone.com" })).json();
  assert.deepEqual(s1, { senderEmail: "hello@torerone.com", isDefault: false, emailConfigured: true });
  assert.equal(CLIENTS[0]!.senderEmail, "hello@torerone.com");
}

await app.close();
console.log("landingPages.check: ok");
