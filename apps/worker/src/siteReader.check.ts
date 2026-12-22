// The links of the AI Responder's knowledge base, on a Prisma made of arrays
// with the web, DNS, the clock, the transcription and the queue all faked. A
// link is something a person typed and a page is someone else's server, so
// every rule of the read has its own case here: https only, no port, no login,
// never a private site (KB_NEVER_HOSTS), a public address after DNS for the
// link and again for every redirect, redirects followed by hand (4 at most,
// never to another site), 6 seconds a request, 1 MB a page counted as it
// streams, HTML only, robots.txt, and for a whole site 150 pages, 4 links
// deep, no query strings, 250 ms between pages. Then the rows: a second read
// updates and never duplicates, text that did not change only moves
// fetchedAt, pages that are gone are dropped only by a read that worked (C28),
// a live page is never stored (the FAQ and the articles are: only the sources
// whose facts are live keep their pages out), a read that is refused says the
// real reason, video transcripts, and the daily job.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), "tf-site-check-"));
process.env.STORAGE_DIR = STORAGE;
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.ANTHROPIC_API_KEY = "";

const { encryptSecret, getPrisma, KB_NEVER_HOSTS, KB_SCOPE } = await import("@toreroflow/db");
const { clearDmKnowledgeCache } = await import("@toreroflow/core");
const { readSource, refreshResponder, robotsAllow, robotsRules, runKnowledgeJob, setSiteSeams, SITE_LIMITS, syncTranscripts } = await import("./siteReader");
const { setHostLookup } = await import("./publicHost");

type Row = Record<string, any>;
const logged: string[] = [];
for (const level of ["log", "warn", "error"] as const) console[level] = (...parts: unknown[]) => void logged.push(parts.map(String).join(" "));

// --- Prisma, as arrays -------------------------------------------------------
const kb: Row[] = [];
const assets: Row[] = [];
let brand: Row | null = null;
/** Every write to the knowledge rows, in order. */
const writes: Array<{ op: "create" | "update" | "delete"; id: string; data?: Row }> = [];
let n = 0;
const val = (x: unknown) => (x instanceof Date ? x.getTime() : (x ?? null));
const match = (row: Row, where: Row = {}): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true;
    if (k === "clientId_scope_sourceUrl") return match(row, v as Row);
    if (v === null || typeof v !== "object" || v instanceof Date) return val(row[k]) === val(v);
    return Object.entries(v as Row).every(([op, y]) => {
      const x = val(row[k]);
      if (op === "in") return (y as unknown[]).includes(x);
      // SQL: a null is never "not in" a list.
      if (op === "notIn") return x !== null && !(y as unknown[]).includes(x);
      if (op === "not") return x !== val(y);
      if (op === "startsWith") return typeof x === "string" && x.startsWith(y as string);
      throw new Error(`the fake does not know ${op}`);
    });
  });
const add = (row: Row): Row => {
  const id = row.id ?? `k${++n}`;
  const r: Row = { id, clientId: "c1", scope: KB_SCOPE, kind: "page", name: id, storageKey: "", extractedText: "", status: "processing", sourceUrl: null, parentId: null, fetchedAt: null, note: null, createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, n)), ...row };
  if (r.sourceUrl !== null && kb.some((o) => o.clientId === r.clientId && o.scope === r.scope && o.sourceUrl === r.sourceUrl)) throw new Error(`Unique constraint failed: ${r.sourceUrl}`);
  kb.push(r);
  return r;
};
const POSTED = { some: { deletedAt: null, targets: { some: { status: "posted" } } } };
const fake = {
  knowledgeFile: {
    findUnique: async ({ where }: Row) => kb.find((r) => match(r, where)) ?? null,
    findMany: async ({ where, distinct }: Row) => {
      const rows = kb.filter((r) => match(r, where));
      return distinct ? rows.filter((r, i) => rows.findIndex((o) => o[distinct[0]] === r[distinct[0]]) === i) : rows;
    },
    count: async ({ where }: Row) => kb.filter((r) => match(r, where)).length,
    create: async ({ data }: Row) => {
      const r = add(data);
      writes.push({ op: "create", id: r.id, data });
      return r;
    },
    update: async ({ where, data }: Row) => {
      const r = kb.find((x) => match(x, where));
      if (!r) throw new Error("update: no such row");
      writes.push({ op: "update", id: r.id, data });
      return Object.assign(r, data);
    },
    deleteMany: async ({ where }: Row) => {
      const gone = kb.filter((r) => match(r, where));
      for (const g of gone) {
        writes.push({ op: "delete", id: g.id });
        kb.splice(kb.indexOf(g), 1);
      }
      return { count: gone.length };
    },
  },
  mediaAsset: {
    // Only a posted video of this brand: the query is checked once, and then the fake reads a "posted" flag.
    findMany: async ({ where }: Row) => {
      assert.equal(where.kind, "video");
      assert.deepEqual(where.posts, POSTED, "only a video with a post that went out and was not deleted");
      const silent = "equals" in where.transcript;
      if (silent) assert.deepEqual([where.sourceDeletedAt, where.durationSec], [null, { lte: 300 }]);
      return assets.filter((a) => a.clientId === where.clientId && a.posted && (silent ? a.transcript === null && a.sourceDeletedAt === null && a.durationSec <= 300 : a.transcript !== null));
    },
    update: async ({ where, data }: Row) => Object.assign(assets.find((a) => a.id === where.id)!, data),
  },
  dmAiBrand: { findUnique: async ({ where }: Row) => (brand && where.clientId === "c1" ? brand : null) },
};
for (const [model, value] of Object.entries(fake)) Object.defineProperty(getPrisma() as any, model, { value, configurable: true });

// --- The web, DNS, the clock and the queue, faked ----------------------------
type Served = (init: RequestInit) => Response | Promise<Response>;
const web = new Map<string, Served>();
const calls: Array<{ url: string; init: RequestInit }> = [];
const fetched = (part: string) => calls.filter((c) => c.url.includes(part)).length;
const html = (body: string, headers: Record<string, string> = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });
const text = (body: string, type = "text/plain") => new Response(body, { headers: { "content-type": type } });
const to = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const serve = (pages: Record<string, Served | string>): void => {
  for (const [url, v] of Object.entries(pages)) web.set(url, typeof v === "string" ? () => html(v) : v);
};
const pauses: number[] = [];
const queued: Array<[string, Row, Row]> = [];
const heard: string[] = [];
let hears: (p: string) => Row | null = () => null;
let clock = Date.UTC(2026, 11, 20, 12);
let live: string[] = [];
const fakeFetch = (async (input: unknown, init: RequestInit = {}) => {
  const url = String(input);
  calls.push({ url, init });
  const h = web.get(url);
  return h ? h(init) : new Response("<p>Not here</p>", { status: 404, headers: { "content-type": "text/html" } });
}) as typeof fetch;
setSiteSeams({
  fetch: fakeFetch,
  pause: async (ms) => void pauses.push(ms),
  enqueue: (async (queue: string, data: Row, opts: Row) => (queued.push([queue, data, opts]), "job")) as any,
  hear: async (p) => (heard.push(p), hears(p) as any),
  now: () => clock,
});
// DNS as a table. Any name not in it is a public address.
const PUBLIC = [{ address: "93.184.216.34", family: 4 }];
const dns: Record<string, Array<{ address: string; family: number }> | (() => Array<{ address: string; family: number }>)> = {
  "inside.example": [{ address: "10.0.0.7", family: 4 }],
  "loop.example": [{ address: "127.0.0.1", family: 4 }],
  "meta.example": [{ address: "169.254.169.254", family: 4 }],
  "home.example": [{ address: "192.168.1.20", family: 4 }],
  "v6loop.example": [{ address: "::1", family: 6 }],
  "v6local.example": [{ address: "fe80::1", family: 6 }],
  "mapped.example": [{ address: "::ffff:10.0.0.7", family: 6 }],
  "nat64.example": [{ address: "64:ff9b::a00:7", family: 6 }],
  "mixed.example": [...PUBLIC, { address: "172.16.4.4", family: 4 }],
  "empty.example": [],
  "nowhere.example": () => {
    throw Object.assign(new Error("getaddrinfo ENOTFOUND nowhere.example"), { code: "ENOTFOUND" });
  },
};
const looked: string[] = [];
setHostLookup(async (host) => {
  looked.push(host);
  const a = dns[host] ?? PUBLIC;
  return typeof a === "function" ? a() : a;
});
// Every request's time limit is the one AbortSignal.timeout was asked for.
const timeouts: number[] = [];
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms: number) => (timeouts.push(ms), realTimeout(ms));

const NOW = new Date(Date.UTC(2026, 11, 20, 12));
const reset = (): void => {
  calls.length = 0;
  looked.length = 0;
  pauses.length = 0;
  writes.length = 0;
  timeouts.length = 0;
};
/** One page link a person added, read once. */
const page = async (sourceUrl: string, at = NOW): Promise<Row> => {
  reset();
  const row = add({ kind: "page", sourceUrl });
  await readSource(row.id, at).catch(() => {});
  return row;
};
const refused = async (sourceUrl: string, note: RegExp, why: string): Promise<Row> => {
  const row = await page(sourceUrl);
  assert.equal(row.status, "failed", why);
  assert.match(row.note ?? "", note, why);
  assert.equal(row.extractedText, "", `${why}: nothing is kept`);
  return row;
};

// --- The live sources name the pages that are never stored -------------------
// (The default reader of the live links, before the cases below swap it for a list.)
const SOURCE_KEY = "source-key-check-0001";
brand = { sources: [{ kind: "fleet", url: "https://cars.example/api/bot/fleet" }], sourceHeader: "Authorization", sourceKeyEnc: encryptSecret(SOURCE_KEY) };
serve({
  "https://cars.example/api/bot/fleet": () => new Response(JSON.stringify({ cars: [{ name: "Urus", url: "https://cars.example/fleet/urus" }] }), { headers: { "content-type": "application/json" } }),
  "https://cars.example/fleet/urus": "<p>Urus: 900 a day, 2500 deposit.</p>",
  "https://cars.example/fleet": "<p>Urus from 900 a day.</p>",
  "https://cars.example/about": "<h1>About</h1><p>Luxury and exotic rentals in West Palm Beach.</p>",
});
await refused("https://cars.example/fleet/urus", /read live each time the AI answers/, "a car's live page");
assert.equal(fetched("/fleet/urus"), 0, "a live page is not even fetched");
await refused("https://cars.example/fleet", /read live each time the AI answers/, "the page above the live pages");
const about = await page("https://cars.example/about");
assert.deepEqual([about.status, about.extractedText], ["ready", "About\n\nLuxury and exotic rentals in West Palm Beach."]);
// The source key goes to the brand's own source and nowhere else: no page of the site is sent it, or any cookie.
for (const c of calls) {
  const sent = JSON.stringify(c.init.headers ?? {}).toLowerCase();
  if (!c.url.includes("/api/bot/")) assert.ok(!sent.includes("authorization") && !sent.includes("cookie") && !sent.includes(SOURCE_KEY), `no key to ${c.url}`);
}
// A live source that cannot be read: the live pages cannot be told from the rest, so nothing is read.
clearDmKnowledgeCache();
web.set("https://cars.example/api/bot/fleet", () => new Response("down", { status: 503 }));
const blind = await refused("https://cars.example/about?x=1", /live sources could not be read just now \(Fleet and availability: HTTP 503\)/, "the live sources are down");
assert.equal(fetched("/about"), 0);
assert.equal(blind.status, "failed");
// A read has 15 seconds here, more than in a reply, and one 503 is tried once more: the page is read.
let hiccups = 1;
clearDmKnowledgeCache();
web.set("https://cars.example/api/bot/fleet", () => (hiccups-- > 0 ? new Response("down", { status: 503 }) : new Response(JSON.stringify({ cars: [] }), { headers: { "content-type": "application/json" } })));
web.set("https://cars.example/about?x=0", web.get("https://cars.example/about")!);
assert.equal((await page("https://cars.example/about?x=0")).status, "ready", "one slow or busy moment of the website stops nothing");
assert.equal(hiccups, -1, "asked twice");
assert.deepEqual(timeouts.slice(0, 2), [15_000, 15_000]);
// The note says the real reason, so the person knows what to fix: the website refused the saved key, or no key is saved yet.
clearDmKnowledgeCache();
web.set("https://cars.example/api/bot/fleet", () => new Response("no", { status: 401 }));
const refusedKey = await refused("https://cars.example/about?x=2", /^The website refused the saved website key, .* Check it in Keys and live sources, then press Read now\.$/, "the website refused the key");
clearDmKnowledgeCache();
brand = { ...brand!, sourceKeyEnc: null };
const noKey = await refused("https://cars.example/about?x=3", /^The website key is not saved yet, .* Save it in Keys and live sources, then press Read now\.$/, "no website key is saved");
for (const r of [blind, refusedKey, noKey]) assert.ok(!r.note.includes(SOURCE_KEY) && !/Press Read now again/i.test(r.note));
// Only the sources whose facts are live keep their pages out (the fleet's booking pages). The tolls source names
// the FAQ and the articles source names the blog and each article: those are pages of the site like any other,
// so they are read and stored.
clearDmKnowledgeCache();
const json = (x: unknown) => () => new Response(JSON.stringify(x), { headers: { "content-type": "application/json" } });
brand = {
  sources: [
    { kind: "fleet", url: "https://cars.example/api/bot/fleet" },
    { kind: "tolls", url: "https://cars.example/api/bot/tolls" },
    { kind: "articles", url: "https://cars.example/api/bot/articles" },
  ],
  sourceHeader: "Authorization",
  sourceKeyEnc: encryptSecret(SOURCE_KEY),
};
serve({
  "https://cars.example/api/bot/fleet": json({ cars: [{ name: "Urus", url: "https://cars.example/fleet/urus" }] }),
  "https://cars.example/api/bot/tolls": json({ tolls: "Tolls are billed after the trip.", faqUrl: "https://cars.example/faq" }),
  "https://cars.example/api/bot/articles": json({ url: "https://cars.example/blog", articles: [{ title: "Five drives", url: "https://cars.example/blog/five-drives" }] }),
  "https://cars.example/faq": "<h1>FAQ</h1><p>Drivers must be 21 or older.</p>",
  "https://cars.example/blog": "<h1>Blog</h1><p>Stories from the road.</p>",
  "https://cars.example/blog/five-drives": "<h1>Five drives</h1><p>A1A at sunrise.</p>",
});
for (const u of ["https://cars.example/faq", "https://cars.example/blog", "https://cars.example/blog/five-drives"]) {
  const stored = await page(u);
  assert.deepEqual([stored.status, stored.note, !!stored.extractedText], ["ready", null, true], `${u} is read and stored`);
}
const urus = kb.find((r) => r.sourceUrl === "https://cars.example/fleet/urus")!;
await readSource(urus.id);
assert.deepEqual([urus.status, urus.extractedText], ["failed", ""], "a car's live page still is not");
assert.match(urus.note, /read live each time the AI answers/);
// A source that is not live and cannot be read stops nothing: only a live one can hide a rate page.
clearDmKnowledgeCache();
web.set("https://cars.example/api/bot/articles", () => new Response("down", { status: 503 }));
const blog = kb.find((r) => r.sourceUrl === "https://cars.example/blog")!;
await readSource(blog.id);
assert.deepEqual([blog.status, blog.note], ["ready", null]);
clearDmKnowledgeCache();
brand = null;
kb.length = 0;
setSiteSeams({ live: async () => live });

// --- One page ------------------------------------------------------------------
serve({ "https://shop.example/faq": "<html><head><title>FAQ</title><script>track()</script></head><body><h1>FAQ</h1><p>We deliver to Miami.</p></body></html>" });
const faq = await page("https://shop.example/faq");
assert.deepEqual([faq.status, faq.extractedText, faq.note], ["ready", "FAQ\n\nWe deliver to Miami.", null], "the words on the page, no script and no markup");
assert.equal(faq.fetchedAt, NOW);
assert.deepEqual(writes[0], { op: "update", id: faq.id, data: { status: "processing", note: null } }, "reading shows while it is read");
const sent = calls.find((c) => c.url === "https://shop.example/faq")!.init;
assert.equal(sent.redirect, "manual", "redirects are never followed by fetch itself");
assert.ok(sent.signal instanceof AbortSignal, "every request has a time limit");
assert.ok(timeouts.length === calls.length && timeouts.every((ms) => ms === 6000), "of 6 seconds");
assert.equal(SITE_LIMITS.pageMs, 6000);
const headers = sent.headers as Record<string, string>;
assert.deepEqual(Object.keys(headers).sort(), ["accept", "user-agent"], "nothing is sent but what a browser would");
assert.doesNotMatch(headers["user-agent"]!, /torero|claude|anthropic|dud/i, "a generic user agent");
// A second read of the same link is the same row.
await readSource(faq.id, new Date(NOW.getTime() + 1000));
assert.equal(kb.filter((r) => r.sourceUrl === "https://shop.example/faq").length, 1);

// https only.
await refused("http://shop.example/faq", /Only https links are read/, "an http link");
assert.equal(calls.length, 0, "an http link is never called");
await refused("ftp://shop.example/faq", /Only https links are read/, "an ftp link");
await refused("file:///etc/passwd", /Only https links are read/, "a file link");
await refused("not a link", /not a link that can be read/, "words that are no link");
// The default port, and no login in the link.
await refused("https://shop.example:8443/faq", /names a port/, "a port");
await refused("https://user:pw@shop.example/faq", /login in it/, "a login");
assert.equal(calls.length, 0);
// The brand's private site is never read, under any name of it.
assert.deepEqual(KB_NEVER_HOSTS, ["dudrents.biz"]);
for (const u of ["https://dudrents.biz/rates", "https://www.dudrents.biz/", "https://app.dudrents.biz/ledger", "https://DUDRENTS.biz/"]) {
  await refused(u, /private, so the AI never reads it/, u);
  assert.deepEqual([calls.length, looked.length], [0, 0], `${u} is never looked up or called`);
}
// A private, loopback or link-local address is refused after DNS, and as numbers.
for (const host of ["inside.example", "loop.example", "meta.example", "home.example", "v6loop.example", "v6local.example", "mapped.example", "nat64.example", "mixed.example", "empty.example", "127.0.0.1", "10.1.2.3", "169.254.169.254", "[::1]", "[fd00::1]"]) {
  await refused(`https://${host}/faq`, /not on the public internet/, host);
  assert.equal(calls.length, 0, `${host} is never called`);
}
// A name that cannot be found is a site that did not answer: failed, and the job fails so the queue tries again.
reset();
const nowhere = add({ kind: "page", sourceUrl: "https://nowhere.example/" });
await assert.rejects(readSource(nowhere.id), /ENOTFOUND/);
assert.deepEqual([nowhere.status, nowhere.note], ["failed", "The site could not be reached just now. Press Read now to try again."]);

// Redirects are followed by hand, and each stop is checked like the first link.
serve({
  "https://shop.example/old-faq": () => to("/faq"),
  "https://shop.example/out": () => to("https://elsewhere.example/landing"),
  "https://elsewhere.example/landing": "<p>ELSEWHERE</p>",
  "https://shop.example/down": () => to("http://shop.example/faq"),
  "https://shop.example/in": () => to("https://inside.example/admin"),
  "https://shop.example/biz": () => to("https://dudrents.biz/rates"),
  "https://shop.example/nowhere": () => new Response(null, { status: 302 }),
});
const moved = await page("https://shop.example/old-faq");
assert.deepEqual([moved.status, moved.extractedText], ["ready", "FAQ\n\nWe deliver to Miami."], "a redirect on the same site is followed");
assert.equal(looked.filter((h) => h === "shop.example").length, 3, "DNS is checked for robots.txt, for the link and again for the redirect");
await refused("https://shop.example/out", /leads to another site/, "a redirect to another site");
assert.equal(fetched("elsewhere.example"), 0, "the other site is never called");
await refused("https://shop.example/down", /Only https links are read/, "a redirect down to http");
assert.equal(fetched("http://"), 0);
await refused("https://shop.example/in", /leads to another site/, "a redirect to an inside name");
assert.equal(fetched("inside.example"), 0);
await refused("https://shop.example/biz", /private, so the AI never reads it/, "a redirect to the private site");
await refused("https://shop.example/nowhere", /redirects too many times/, "a redirect to nowhere");
// The same name can answer differently the second time it is asked: the address is checked on every stop.
let asks = 0;
dns["flip.example"] = () => (++asks <= 2 ? PUBLIC : [{ address: "10.0.0.9", family: 4 }]);
serve({ "https://flip.example/a": () => to("/b"), "https://flip.example/b": "<p>INSIDE-ONLY</p>" });
await refused("https://flip.example/a", /not on the public internet/, "a name that turns private between two stops");
assert.deepEqual([fetched("flip.example/a"), fetched("flip.example/b")], [1, 0], "the second stop is never called");
// Four redirects are followed, a fifth is not.
for (let i = 0; i < 9; i++) web.set(`https://shop.example/r${i}`, () => to(`/r${i + 1}`));
const chain = await refused("https://shop.example/r0", /redirects too many times/, "a chain of redirects");
assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => fetched(`/r${i}`)), [1, 1, 1, 1, 1, 0], "5 requests, never a sixth");
assert.equal(SITE_LIMITS.hops, 4);
web.set("https://shop.example/r4", () => html("<p>Four hops in.</p>"));
await readSource(chain.id);
assert.deepEqual([chain.status, chain.extractedText, chain.note], ["ready", "Four hops in.", null], "four redirects are followed, and a read that works clears the note");

// 1 MB a page, counted as it arrives: a server that never stops is cut off.
let pulled = 0;
serve({
  "https://shop.example/endless": () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(c) {
          pulled++;
          c.enqueue(new Uint8Array(300_000).fill(97));
        },
      }),
      { headers: { "content-type": "text/html" } },
    ),
  "https://shop.example/declared": () => html("<p>small</p>", { "content-length": "1000001" }),
  "https://shop.example/exact": () => html(`<p>${"a".repeat(999_000)}</p>`),
});
await refused("https://shop.example/endless", /over 1 MB/, "a page that never ends");
assert.ok(pulled >= 4 && pulled <= 6, `the read stops just past 1 MB (${pulled} chunks of 300 KB)`);
await refused("https://shop.example/declared", /over 1 MB/, "a page that says it is too big");
assert.equal((await page("https://shop.example/exact")).status, "ready", "a page under the cap is read");
assert.equal(SITE_LIMITS.bytes, 1_000_000);
// The time limit: a request that runs out of time is a site that did not answer.
serve({ "https://shop.example/slow": () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")) });
reset();
const slow = add({ kind: "page", sourceUrl: "https://shop.example/slow" });
await assert.rejects(readSource(slow.id), /timeout/);
assert.deepEqual([slow.status, slow.note], ["failed", "The site could not be reached just now. Press Read now to try again."]);
// HTML only.
serve({
  "https://shop.example/menu.pdf": () => text("%PDF-1.4", "application/pdf"),
  "https://shop.example/data": () => text('{"rate":900}', "application/json"),
  "https://shop.example/plain": () => text("just text"),
  "https://shop.example/untyped": () => new Response("<p>hm</p>", { headers: { "content-type": "" } }),
  "https://shop.example/gone": () => new Response("<p>gone</p>", { status: 410, headers: { "content-type": "text/html" } }),
  "https://shop.example/locked": () => new Response("<p>no</p>", { status: 403, headers: { "content-type": "text/html" } }),
  "https://shop.example/busy": () => new Response("<p>busy</p>", { status: 503, headers: { "content-type": "text/html" } }),
  "https://shop.example/app": "<html><body><div id='root'></div><script>render()</script></body></html>",
});
for (const p of ["menu.pdf", "data", "plain", "untyped"]) await refused(`https://shop.example/${p}`, /not a web page/, p);
await refused("https://shop.example/missing", /was not found/, "a 404");
await refused("https://shop.example/gone", /was not found/, "a 410");
await refused("https://shop.example/locked", /would not show that page \(403\)/, "a 403");
// A page with no words is failed, never ready with no text.
await refused("https://shop.example/app", /No text could be read from this page/, "a page that only shows in a browser");
// The site having trouble is tried again by the queue.
reset();
const busy = add({ kind: "page", sourceUrl: "https://shop.example/busy" });
await assert.rejects(readSource(busy.id), /503/);
assert.equal(busy.status, "failed");
// robots.txt is honored, for one page too.
serve({ "https://shop.example/robots.txt": () => text("User-agent: *\nDisallow: /private\n"), "https://shop.example/private/prices": "<p>SECRET-PRICES</p>" });
await refused("https://shop.example/private/prices", /robots\.txt/, "a page robots.txt disallows");
assert.equal(fetched("/private/prices"), 0, "and it is never fetched");
// A page the live sources give is never stored, even reached by a redirect.
live = ["https://shop.example/fleet/urus"];
serve({ "https://shop.example/urus": () => to("/fleet/urus"), "https://shop.example/fleet/urus": "<p>900 a day</p>" });
await refused("https://shop.example/urus", /read live each time the AI answers/, "a redirect that ends on a live page");
live = [];

// Only a link a person added is read by this job.
reset();
const child = add({ kind: "page", sourceUrl: "https://shop.example/child", parentId: faq.id, status: "ready", extractedText: "kept" });
const studio = add({ kind: "page", scope: "studio", sourceUrl: "https://shop.example/studio", status: "ready" });
const file = add({ kind: "text", sourceUrl: null, status: "ready", storageKey: "c1/knowledge/x.txt" });
const studyRow = add({ kind: "study", sourceUrl: "seed:dud-rents/answers.md", status: "ready", extractedText: "Pinned." });
for (const r of [child, studio, file, studyRow]) await readSource(r.id);
await readSource("no-such-row");
assert.deepEqual([calls.length, writes.length], [0, 0], "a page of a site, a studio row, a file and a study document are left alone");

// --- robots.txt, on its own ---------------------------------------------------
const rules = robotsRules(
  ["# a comment", "User-agent: badbot", "Disallow: /", "", "User-agent: *", "User-agent: other", "Disallow: /admin # not for programs", "Allow: /admin/help", "Disallow: /*.php$", "Disallow: /tmp*/cache", "Disallow:", "", "User-agent: lastbot", "Disallow: /everything"].join("\r\n"),
);
assert.deepEqual(rules, [
  { allow: false, path: "/admin" },
  { allow: true, path: "/admin/help" },
  { allow: false, path: "/*.php$" },
  { allow: false, path: "/tmp*/cache" },
]);
for (const [p, ok] of [
  ["/", true],
  ["/about", true],
  ["/admin", false],
  ["/admin/users", false],
  ["/admin/help", true],
  ["/admin/help/more", true],
  ["/index.php", false],
  ["/index.php5", true],
  ["/a/b/c.php", false],
  ["/tmp1/cache", false],
  ["/tmp/x/cache/y", false],
  ["/tmp", true],
  ["/everything", true],
] as const) {
  assert.equal(robotsAllow(rules, p), ok, `robots: ${p}`);
}
assert.equal(robotsAllow(robotsRules("User-agent: *\nDisallow: /x\nAllow: /x"), "/x"), true, "Allow wins a tie");
assert.equal(robotsAllow(robotsRules("User-agent: *\nDisallow: /fish$"), "/fish"), false);
assert.equal(robotsAllow(robotsRules("User-agent: *\nDisallow: /fish$"), "/fishing"), true);
assert.equal(robotsAllow([], "/anything"), true, "no rules, nothing disallowed");
// A hostile pattern cannot make the match slow.
const hostile = robotsRules(`User-agent: *\nDisallow: /${"*a".repeat(400)}$`);
const t0 = Date.now();
for (let i = 0; i < 200; i++) robotsAllow(hostile, `/${"a".repeat(399)}b${"a".repeat(1500)}c`);
assert.ok(Date.now() - t0 < 2000, "a pattern of 400 wildcards is matched in one pass");
assert.equal(robotsRules(`User-agent: *\n${"Disallow: /x\n".repeat(900)}`).length, 500, "at most 500 rules are kept");

// --- A whole site -------------------------------------------------------------
kb.length = 0;
live = ["https://cars.example/fleet/urus"];
const link = (...hrefs: string[]) => hrefs.map((h) => `<a class="nav" href="${h}">x</a>`).join(" ");
const site: Record<string, Served | string> = {
  "https://cars.example/robots.txt": () => text("User-agent: *\nDisallow: /admin\nAllow: /admin/help\nDisallow: /*.php$\n"),
  "https://cars.example/llms.txt": () => text("# Cars\n- [About](https://cars.example/about)\n- [Policies](/policies)\n- [Elsewhere](https://elsewhere.example/llms)\n"),
  "https://cars.example/sitemap.xml": () =>
    text(
      `<?xml version="1.0"?><urlset>${["https://cars.example/faq", "https://cars.example/fleet/urus", "https://cars.example/search?q=1", "https://cars.example/brochure.pdf", "http://cars.example/insecure", "https://elsewhere.example/sitemap-page", "https://cars.example:8443/port"].map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`,
      "application/xml",
    ),
  "https://cars.example/": `<h1>Cars</h1><p>Luxury rentals.</p>${link("/about", "/faq/", "/contact", "/admin/secret", "/admin/help", "/fleet", "/fleet/urus", "https://elsewhere.example/x", "mailto:hello@cars.example", "/search?q=cars", "/photo.jpg", "javascript:void(0)", "#top", "/deep/1", "https://www.cars.example/contact", "/old.php", "/leave", "http://cars.example/insecure2", "https://dudrents.biz/rates")} <a href='/single'>s</a> <a href=/bare>b</a>`,
  "https://cars.example/about": `<h1>About</h1><p>West Palm Beach.</p>${link("/", "/faq")}`,
  "https://cars.example/policies": "<h1>Policies</h1><p>Full coverage insurance is required.</p>",
  "https://cars.example/faq": "<h1>FAQ</h1><p>Daily rentals only.</p>",
  "https://cars.example/contact": "<h1>Contact</h1><p>Message us here.</p>",
  "https://cars.example/admin/help": "<h1>Help</h1><p>How booking works.</p>",
  "https://cars.example/admin/secret": "<p>ADMIN-SECRET</p>",
  "https://cars.example/old.php": "<p>OLD-PHP</p>",
  "https://cars.example/fleet": "<p>FLEET-RATES</p>",
  "https://cars.example/fleet/urus": "<p>URUS-RATE</p>",
  "https://cars.example/search?q=cars": "<p>SEARCH</p>",
  "https://cars.example/photo.jpg": "<p>PHOTO</p>",
  "https://cars.example/single": "<p>Single quotes work.</p>",
  "https://cars.example/bare": "<p>No quotes work.</p>",
  "https://cars.example/leave": () => to("https://elsewhere.example/landing"),
  "https://cars.example/deep/1": `<p>Deep one.</p>${link("/deep/2")}`,
  "https://cars.example/deep/2": `<p>Deep two.</p>${link("/deep/3")}`,
  "https://cars.example/deep/3": `<p>Deep three.</p>${link("/deep/4")}`,
  "https://cars.example/deep/4": `<p>Deep four.</p>${link("/deep/5")}`,
  "https://cars.example/deep/5": "<p>DEEP-FIVE</p>",
};
web.clear();
serve(site);
serve({ "https://elsewhere.example/landing": "<p>ELSEWHERE</p>", "https://elsewhere.example/x": "<p>ELSEWHERE</p>" });
// A page a person added on its own, on the same site, before the site was added.
const own = add({ kind: "page", sourceUrl: "https://cars.example/contact", status: "ready", extractedText: "Their own copy.", name: "cars.example/contact" });
const root = add({ kind: "site", sourceUrl: "https://cars.example/", name: "cars.example" });
reset();
await readSource(root.id, NOW);
const pagesOf = (id: string) => kb.filter((r) => r.parentId === id);
const STORED = ["https://cars.example", "https://cars.example/about", "https://cars.example/admin/help", "https://cars.example/bare", "https://cars.example/deep/1", "https://cars.example/deep/2", "https://cars.example/deep/3", "https://cars.example/deep/4", "https://cars.example/faq", "https://cars.example/policies", "https://cars.example/single"];
assert.deepEqual(pagesOf(root.id).map((r) => r.sourceUrl).sort(), STORED, "the pages of the site, each once");
for (const p of pagesOf(root.id)) {
  assert.deepEqual([p.kind, p.scope, p.clientId, p.status, p.storageKey, p.note, p.fetchedAt], ["page", KB_SCOPE, "c1", "ready", "", null, NOW], p.sourceUrl);
  assert.equal(p.name, p.sourceUrl.replace("https://", ""), "the title over its text in a prompt");
  assert.ok(p.extractedText.trim(), "never a page with no text");
}
assert.equal(kb.find((r) => r.sourceUrl === "https://cars.example/faq")!.extractedText, "FAQ\n\nDaily rentals only.");
// The site's own row stays the site: its front page is a page under it, never in its place.
assert.deepEqual([root.kind, root.sourceUrl, root.status, root.note, root.fetchedAt, root.extractedText], ["site", "https://cars.example/", "ready", "11 pages", NOW, ""]);
// The page a person added on its own stays theirs.
assert.deepEqual([own.parentId, own.extractedText], [null, "Their own copy."]);
// What was never called, each for its own rule.
for (const [part, why] of [
  ["/admin/secret", "robots.txt disallows it"],
  ["/old.php", "robots.txt disallows it by pattern"],
  ["/search", "a query string"],
  ["/photo.jpg", "not a page"],
  ["/brochure.pdf", "not a page"],
  ["http://", "https only"],
  [":8443", "the default port only"],
  ["elsewhere.example", "another site"],
  ["dudrents.biz", "the private site"],
  ["/fleet", "a live page, and the page above it"],
  ["/deep/5", "more than 4 links from the start"],
] as const) {
  assert.equal(fetched(part), 0, `never called: ${part} (${why})`);
}
assert.equal(SITE_LIMITS.depth, 4);
const stored = JSON.stringify(kb);
for (const never of ["ADMIN-SECRET", "OLD-PHP", "FLEET-RATES", "URUS-RATE", "SEARCH", "PHOTO", "ELSEWHERE", "DEEP-FIVE"]) assert.ok(!stored.includes(never), `never stored: ${never}`);
// Each page is called once, however many links point at it ("/faq/", "/faq", the sitemap, "www.").
for (const u of [...STORED.slice(1), "https://cars.example/", "https://cars.example/contact"]) assert.equal(calls.filter((c) => c.url === u).length, 1, `called once: ${u}`);
assert.equal(fetched("www.cars.example"), 0);
// 250 ms between two pages, and every request checked after DNS.
const tried = calls.filter((c) => (c.init.headers as Record<string, string>).accept.startsWith("text/html")).length;
assert.equal(tried, 13, "11 pages kept, the person's own page and the redirect away");
assert.deepEqual(pauses, Array(tried - 1).fill(250), "a pause between two pages");
assert.equal(looked.length, calls.length, "DNS is checked before every request");
assert.ok(calls.every((c) => c.init.redirect === "manual" && c.init.signal instanceof AbortSignal));
// The site's row says how far the read is, then how many pages it has.
const notes = writes.filter((w) => w.id === root.id).map((w) => w.data!.note);
assert.equal(notes[0], null);
assert.match(notes[1], /^Reading 1 of \d+$/);
assert.ok(notes.slice(1, -1).every((x: string) => /^Reading \d+ of \d+$/.test(x)) && notes.length >= 4);
assert.equal(notes.at(-1), "11 pages");

// A second read: the same rows. Text that did not change only moves fetchedAt.
const LATER = new Date(NOW.getTime() + 86_400_000);
site["https://cars.example/faq"] = "<h1>FAQ</h1><p>Daily rentals only. A few hours counts as a day.</p>";
serve(site);
reset();
await readSource(root.id, LATER);
assert.deepEqual(pagesOf(root.id).map((r) => r.sourceUrl).sort(), STORED, "no page twice, no page lost");
assert.equal(writes.filter((w) => w.op === "create" || w.op === "delete").length, 0);
const pageWrites = writes.filter((w) => w.id !== root.id);
assert.equal(pageWrites.length, 11);
const changed = kb.find((r) => r.sourceUrl === "https://cars.example/faq")!;
for (const w of pageWrites) {
  if (w.id === changed.id) assert.deepEqual(w.data, { extractedText: "FAQ\n\nDaily rentals only. A few hours counts as a day.", status: "ready", note: null, fetchedAt: LATER });
  else assert.deepEqual(w.data, { fetchedAt: LATER }, "an unchanged page: only when it was read moves");
}

// A page that is gone is dropped by a read that worked: the start page read, and at least half of the pages seen again (C28).
web.delete("https://cars.example/single");
site["https://cars.example/"] = String(site["https://cars.example/"]).replace("<a href='/single'>s</a>", "");
serve(site);
reset();
await readSource(root.id, LATER);
assert.deepEqual(pagesOf(root.id).map((r) => r.sourceUrl).sort(), STORED.filter((u) => !u.endsWith("/single")));
assert.equal(root.note, "10 pages");
// A read that saw less than half of them drops nothing: the site is having a bad day.
const keptUrls = pagesOf(root.id).map((r) => r.sourceUrl).sort();
web.clear();
serve({ "https://cars.example/": "<h1>Cars</h1><p>Back soon.</p>" });
reset();
await readSource(root.id, LATER);
assert.deepEqual(pagesOf(root.id).map((r) => r.sourceUrl).sort(), keptUrls, "nothing is dropped");
assert.equal(writes.filter((w) => w.op === "delete").length, 0);
assert.deepEqual([root.status, root.note], ["ready", "10 pages"]);
// The start page failing fails the read, and nothing stored is touched.
web.clear();
serve({ "https://cars.example/": () => new Response("down", { status: 500, headers: { "content-type": "text/html" } }) });
reset();
await assert.rejects(readSource(root.id, LATER), /500/);
assert.deepEqual([root.status, root.note], ["failed", "The site could not be reached just now. Press Read now to try again."]);
assert.deepEqual(pagesOf(root.id).map((r) => r.sourceUrl).sort(), keptUrls);
assert.ok(pagesOf(root.id).every((r) => r.status === "ready"), "its pages stay ready, so the AI keeps what it knew");
// A site that asks not to be read is not read.
web.clear();
serve({ "https://closed.example/robots.txt": () => text("User-agent: *\nDisallow: /\n"), "https://closed.example/": "<p>CLOSED</p>" });
const closed = add({ kind: "site", sourceUrl: "https://closed.example/" });
reset();
await readSource(closed.id);
assert.deepEqual([closed.status, fetched("closed.example/") - fetched("robots.txt")], ["failed", 0]);
assert.match(closed.note, /robots\.txt/);
// A site with no words on its pages is failed, never ready with no text.
serve({ "https://spa.example/": "<div id='root'></div><script>app()</script>" });
const spa = add({ kind: "site", sourceUrl: "https://spa.example/" });
await readSource(spa.id);
assert.equal(spa.status, "failed");
assert.match(spa.note, /No text could be read from this site/);
assert.equal(pagesOf(spa.id).length, 0);

// The page cap: 150 pages are tried in one read, however many the site has.
web.clear();
live = [];
serve({ "https://big.example/": `<p>Big.</p>${link(...Array.from({ length: 400 }, (_, i) => `/p/${i}`))}` });
for (let i = 0; i < 400; i++) web.set(`https://big.example/p/${i}`, () => html(`<p>Page ${i}.</p>`));
const bigSite = add({ kind: "site", sourceUrl: "https://big.example/" });
reset();
await readSource(bigSite.id);
assert.equal(SITE_LIMITS.pages, 150);
assert.equal(calls.filter((c) => c.url === "https://big.example/" || c.url.includes("/p/")).length, 150, "150 pages called, never page 151");
assert.deepEqual([pagesOf(bigSite.id).length, bigSite.note], [150, "150 pages"]);
// The time cap: a read that runs out of time stops, keeps what it has and drops nothing.
web.set("https://big.example/", () => html(`<p>Big.</p>${link("/p/0", "/p/1", "/p/2", "/p/3", "/p/4", "/p/5")}`));
const start = clock;
let reads = 0;
web.set("https://big.example/p/1", () => (++reads, (clock = start + SITE_LIMITS.runMs + 1), html("<p>Page 1.</p>")));
reset();
await readSource(bigSite.id);
clock = start;
assert.equal(reads, 1);
assert.equal(fetched("/p/2"), 0, "nothing is read after the time is up");
assert.deepEqual([pagesOf(bigSite.id).length, writes.filter((w) => w.op === "delete").length, bigSite.status], [150, 0, "ready"]);

// A hostile llms.txt cannot make the read slow: its links are found in one pass (a link is 500 characters at most),
// and only its first 200 000 characters are read.
web.clear();
serve({
  "https://slow.example/": "<p>Front page.</p>",
  "https://slow.example/llms.txt": () => text(`- [About](/about)\n${"](".repeat(60_000)}\n${"x".repeat(80_000)}\n- [Late](/late)\n`),
  "https://slow.example/about": "<p>About us.</p>",
  "https://slow.example/late": "<p>LATE-PAGE</p>",
});
const slowSite = add({ kind: "site", sourceUrl: "https://slow.example/" });
reset();
const began = Date.now();
await readSource(slowSite.id);
assert.ok(Date.now() - began < 1500, `120 000 characters of "](" are read in one pass (${Date.now() - began} ms)`);
assert.deepEqual(pagesOf(slowSite.id).map((r) => r.sourceUrl).sort(), ["https://slow.example", "https://slow.example/about"]);
assert.equal(fetched("/late"), 0, "what stands past 200 000 characters is not read");

// A sitemap index: 5 of its sitemaps are read, and only this site's.
web.clear();
serve({
  "https://idx.example/": "<p>Index site.</p>",
  "https://idx.example/sitemap.xml": () => text(`<sitemapindex>${[0, 1, 2, 3, 4, 5, 6].map((i) => `<sitemap><loc>https://idx.example/sm${i}.xml</loc></sitemap>`).join("")}</sitemapindex>`, "text/xml"),
  "https://idx.example/sm0.xml": () => text("<urlset><url><loc> https://idx.example/from-sitemap </loc></url></urlset>", "application/xml"),
  "https://idx.example/sm1.xml": () => to("https://elsewhere.example/sm.xml"),
  "https://idx.example/from-sitemap": "<p>Found through the sitemap.</p>",
});
const idx = add({ kind: "site", sourceUrl: "https://idx.example/" });
reset();
await readSource(idx.id);
assert.deepEqual(pagesOf(idx.id).map((r) => r.sourceUrl).sort(), ["https://idx.example", "https://idx.example/from-sitemap"]);
assert.deepEqual([0, 4, 5, 6].map((i) => fetched(`/sm${i}.xml`)), [1, 1, 0, 0], "5 sitemaps at most");
assert.equal(fetched("elsewhere.example"), 0);
// "www." is the same site: a site that answers on www is read there.
serve({ "https://bare.example/": () => to("https://www.bare.example/", 301), "https://www.bare.example/": `<p>Welcome.</p>${link("/hours")}`, "https://www.bare.example/hours": "<p>Open 7 AM to 8 PM.</p>" });
const www = add({ kind: "site", sourceUrl: "https://bare.example/" });
await readSource(www.id);
assert.deepEqual(pagesOf(www.id).map((r) => r.sourceUrl).sort(), ["https://www.bare.example", "https://www.bare.example/hours"]);

// A redirect inside a site can end where a page may not be kept: a live page, a query string, a page robots.txt disallows.
web.clear();
live = ["https://turn.example/fleet/urus"];
serve({
  "https://turn.example/robots.txt": () => text("User-agent: *\nDisallow: /members\n"),
  "https://turn.example/": `<p>Turns.</p>${link("/promo", "/find", "/join", "/fine")}`,
  "https://turn.example/promo": () => to("/fleet/urus"),
  "https://turn.example/fleet/urus": "<p>LIVE-RATE 900 a day</p>",
  "https://turn.example/find": () => to("/results?q=all"),
  "https://turn.example/results?q=all": "<p>QUERY-PAGE</p>",
  "https://turn.example/join": () => to("/members/area"),
  "https://turn.example/members/area": "<p>MEMBERS-ONLY</p>",
  "https://turn.example/fine": () => to("/fine-page"),
  "https://turn.example/fine-page": "<p>A page that moved.</p>",
});
const turn = add({ kind: "site", sourceUrl: "https://turn.example/" });
await readSource(turn.id);
assert.deepEqual(pagesOf(turn.id).map((r) => r.sourceUrl).sort(), ["https://turn.example", "https://turn.example/fine-page"], "a page that moved is kept where it ended, the rest are not kept");
for (const never of ["LIVE-RATE", "QUERY-PAGE", "MEMBERS-ONLY"]) assert.ok(!JSON.stringify(kb).includes(never), `never stored: ${never}`);
live = [];

// --- Posted videos ------------------------------------------------------------
kb.length = 0;
const seg = (...lines: string[]) => lines.map((t, i) => ({ start: i, end: i + 1, text: t }));
assets.push(
  { id: "v1", clientId: "c1", posted: true, originalName: "Urus walkaround.mp4", storageKey: "c1/v1/source.mp4", transcript: seg("We deliver to Miami.", " Daily rentals only. "), sourceDeletedAt: null, durationSec: 40 },
  { id: "v2", clientId: "c1", posted: true, originalName: "How booking works.mp4", storageKey: "c1/v2/source.mp4", transcript: null, sourceDeletedAt: null, durationSec: 55 },
  { id: "v3", clientId: "c1", posted: true, originalName: "Swept.mp4", storageKey: "c1/v3/source.mp4", transcript: null, sourceDeletedAt: new Date(), durationSec: 30 },
  { id: "v4", clientId: "c1", posted: false, originalName: "Draft.mp4", storageKey: "c1/v4/source.mp4", transcript: seg("NOT-POSTED"), sourceDeletedAt: null, durationSec: 30 },
  { id: "v5", clientId: "c1", posted: true, originalName: "Long.mp4", storageKey: "c1/v5/source.mp4", transcript: null, sourceDeletedAt: null, durationSec: 3600 },
  { id: "v6", clientId: "c1", posted: true, originalName: "Music only.mp4", storageKey: "c1/v6/source.mp4", transcript: null, sourceDeletedAt: null, durationSec: 20 },
  { id: "v7", clientId: "c2", posted: true, originalName: "Other brand.mp4", storageKey: "c2/v7/source.mp4", transcript: seg("OTHER-BRAND-VIDEO"), sourceDeletedAt: null, durationSec: 20 },
);
const theirs = add({ clientId: "c2", kind: "transcript", sourceUrl: "media:v7", status: "ready", extractedText: "OTHER-BRAND-VIDEO" });
const dropped = add({ kind: "text", name: "notes.txt", status: "ready", extractedText: "A file." });
hears = (p) => (p.includes("v2") ? { segments: seg("Pick a car, pick your dates.") } : null);
reset();
assert.equal(await syncTranscripts("c1", NOW), 2);
const scripts = () => kb.filter((r) => r.clientId === "c1" && r.kind === "transcript");
assert.deepEqual(
  scripts().map((r) => [r.sourceUrl, r.name, r.extractedText, r.status, r.parentId, r.scope, r.fetchedAt]).sort(),
  [
    ["media:v1", "Urus walkaround.mp4", "We deliver to Miami. Daily rentals only.", "ready", null, KB_SCOPE, NOW],
    ["media:v2", "How booking works.mp4", "Pick a car, pick your dates.", "ready", null, KB_SCOPE, NOW],
  ],
  "one row for each posted video that has a transcript",
);
// A posted video nobody transcribed, its file still on disk and short enough, is heard. No other is.
assert.deepEqual(heard.sort(), [path.join(STORAGE, "c1/v2/source.mp4"), path.join(STORAGE, "c1/v6/source.mp4")]);
assert.deepEqual(assets.find((a) => a.id === "v2")!.transcript, seg("Pick a car, pick your dates."), "what was heard is kept on the video");
assert.equal(assets.find((a) => a.id === "v6")!.transcript, null);
// Again: the same rows, and only when they were read moves.
reset();
await syncTranscripts("c1", LATER);
assert.equal(scripts().length, 2);
assert.deepEqual(writes.map((w) => [w.op, w.data]), [["update", { fetchedAt: LATER }], ["update", { fetchedAt: LATER }]]);
// A video that is no longer posted loses its row. Another brand's rows and a person's files are never touched.
assets.find((a) => a.id === "v1")!.posted = false;
await syncTranscripts("c1", LATER);
assert.deepEqual(scripts().map((r) => r.sourceUrl), ["media:v2"]);
assert.ok(kb.includes(theirs) && kb.includes(dropped));

// --- The daily job, and the queue's jobs --------------------------------------
kb.length = 0;
queued.length = 0;
const s1 = add({ kind: "site", sourceUrl: "https://cars.example/", status: "ready" });
add({ kind: "page", sourceUrl: "https://cars.example/about", parentId: s1.id, status: "ready" });
const p1 = add({ kind: "page", sourceUrl: "https://shop.example/faq", status: "failed" });
const p2 = add({ clientId: "c2", kind: "page", sourceUrl: "https://other.example/", status: "ready" });
add({ kind: "text", status: "ready", storageKey: "c1/knowledge/a.txt" });
add({ kind: "transcript", sourceUrl: "media:v2", status: "ready" });
add({ kind: "study", sourceUrl: "seed:dud-rents/style.md", status: "ready" });
add({ clientId: "c3", kind: "study", sourceUrl: "seed:x", status: "ready" });
add({ clientId: "c4", scope: "studio", kind: "page", sourceUrl: "https://studio.example/", status: "ready" });
await refreshResponder();
assert.deepEqual(
  queued.filter(([, d]) => d.kind === "responder-read"),
  [s1, p1, p2].map((r) => ["knowledge", { kind: "responder-read", knowledgeFileId: r.id }, { key: `responder-read:${r.id}` }]),
  "every link a person added is read again, never a page of a site, a file or another scope",
);
assert.deepEqual(
  queued.filter(([, d]) => d.kind === "responder-transcripts"),
  ["c1", "c2", "c3"].map((c) => ["knowledge", { kind: "responder-transcripts", clientId: c }, { key: `responder-transcripts:${c}` }]),
  "and every brand with a knowledge base gets its transcripts, each once",
);
// The jobs of the "knowledge" queue.
queued.length = 0;
await runKnowledgeJob({ kind: "responder-refresh" });
assert.equal(queued.length, 6);
web.clear();
serve({ "https://shop.example/faq": "<p>Read by the job.</p>" });
await runKnowledgeJob({ kind: "responder-read", knowledgeFileId: p1.id });
assert.deepEqual([p1.status, p1.extractedText], ["ready", "Read by the job."]);
assets.find((a) => a.id === "v1")!.posted = true;
await runKnowledgeJob({ kind: "responder-transcripts", clientId: "c1" });
assert.deepEqual(scripts().map((r) => r.sourceUrl).sort(), ["media:v1", "media:v2"]);
// A job with no kind is a dropped file, as it always was.
fs.mkdirSync(path.join(STORAGE, "c1", "knowledge"), { recursive: true });
fs.writeFileSync(path.join(STORAGE, "c1", "knowledge", "hours.txt"), "Open 7 AM to 8 PM.");
const hours = add({ kind: "text", name: "hours.txt", storageKey: "c1/knowledge/hours.txt" });
await runKnowledgeJob({ knowledgeFileId: hours.id });
assert.deepEqual([hours.status, hours.extractedText], ["ready", "Open 7 AM to 8 PM."]);
// A job this worker does not know does nothing.
reset();
for (const odd of [{ kind: "something-else", knowledgeFileId: hours.id }, { kind: "responder-read" }, { kind: "responder-transcripts" }, {}]) await runKnowledgeJob(odd as any);
assert.deepEqual([calls.length, writes.length], [0, 0]);

// No key and no token is in anything that was logged.
assert.ok(!logged.join("\n").includes(SOURCE_KEY));

fs.rmSync(STORAGE, { recursive: true, force: true });
process.stdout.write("siteReader.check ok\n");
