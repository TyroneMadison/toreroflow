// AI replies per brand: the brand settings and their defaults, the patch
// schema, the source header, the scrub, the text the model reads (fleet
// ranges, failed sources, the cap), the links it may send, the fail-safe for a
// source that is down, opt-out, the disclosure line, and the one-minute cache.
import assert from "node:assert/strict";
import { dmAiOptOut, dmAiSettingsOf } from "./dmAi";
import {
  clearDmKnowledgeCache,
  dmAiBrandOf,
  dmAiBrandPatchSchema,
  dmAiBrandViewOf,
  dmAiDisclosureText,
  dmAiTurn,
  fetchDmKnowledge,
  knowledgeBlock,
  knowledgeGap,
  knowledgeLinks,
  scrubKnowledge,
  sourceHeaders,
  type DmKnowledgeResult,
} from "./dmAiKnowledge";

const DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014, 0x2015)}]`);
const decrypt = (s: string) => {
  if (!s.startsWith("enc:")) throw new Error("bad blob");
  return s.slice(4);
};

// ---- 1. the brand settings ----
assert.deepEqual(dmAiBrandOf(null, decrypt), {
  sources: [],
  sourceHeader: "Authorization",
  sourceKey: null,
  contactEmail: null,
  disclose: true,
  discloseText: "",
  anthropicKey: null,
});
const brand = dmAiBrandOf(
  {
    sources: [{ kind: "fleet", url: "https://dudrents.biz/api/bot/fleet-availability" }, { kind: "nope", url: "https://x.test" }, { kind: "promos", url: "http://insecure.test" }, "junk", ...Array.from({ length: 12 }, (_, i) => ({ kind: "page", url: `https://x.test/${i}` }))],
    sourceHeader: "bad header!",
    sourceKeyEnc: "garbage",
    anthropicKeyEnc: "enc:sk-ant-abcdefghijklmnopqrstuvwxyz1234",
    contactEmail: " hello@sample.test ",
    disclose: false,
  },
  decrypt,
);
assert.equal(brand.sources.length, 10, "junk dropped, at most 10");
assert.deepEqual(brand.sources[0], { kind: "fleet", url: "https://dudrents.biz/api/bot/fleet-availability" });
assert.ok(!brand.sources.some((s) => s.url.startsWith("http:")), "https only");
assert.equal(brand.sourceHeader, "Authorization", "a bad header reads as Authorization");
assert.equal(brand.sourceKey, null, "a key that cannot be decrypted reads as none");
assert.equal(brand.anthropicKey, "sk-ant-abcdefghijklmnopqrstuvwxyz1234");
assert.equal(brand.contactEmail, "hello@sample.test");
assert.equal(brand.disclose, false);
const view = dmAiBrandViewOf({ sourceKeyEnc: "enc:secret-source-key-9876", anthropicKeyEnc: "enc:sk-ant-abcdefghijklmnopqrstuvwxyz1234", updatedAt: new Date("2026-12-02T18:00:00Z") }, decrypt);
assert.equal(view.hasSourceKey, true);
assert.equal(view.sourceKeyLast4, "9876");
assert.equal(view.anthropicKeyLast4, "1234");
assert.equal(view.updatedAt, "2026-12-02T18:00:00.000Z");
assert.ok(!JSON.stringify(view).includes("secret-source-key") && !JSON.stringify(view).includes("enc:"), "the view never holds a key or its blob");

// ---- 2. the patch schema ----
const ok = (b: unknown) => dmAiBrandPatchSchema.safeParse(b).success;
assert.ok(ok({}));
assert.ok(ok({ sources: [{ kind: "fleet", url: "https://dudrents.biz/api/bot/fleet-availability" }] }));
assert.equal(ok({ sources: [{ kind: "fleet", url: "http://dudrents.biz/x" }] }), false, "https only");
assert.equal(ok({ sources: [{ kind: "weather", url: "https://x.test" }] }), false, "known kinds only");
assert.equal(ok({ sources: Array.from({ length: 11 }, () => ({ kind: "page", url: "https://x.test" })) }), false, "at most 10");
assert.equal(ok({ sources: [{ kind: "page", url: "https://x.test", extra: 1 }] }), false, "strict sources");
assert.ok(ok({ sourceHeader: "X-Bot-Key" }));
assert.equal(ok({ sourceHeader: "X Bot Key" }), false, "header names are letters, digits and hyphens");
assert.equal(ok({ sourceHeader: "x".repeat(61) }), false);
assert.ok(ok({ sourceKey: "12345678" }));
assert.equal(ok({ sourceKey: "1234567" }), false, "a key is at least 8 characters");
assert.ok(ok({ sourceKey: null }), "null removes it");
assert.ok(ok({ anthropicKey: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz_-12" }));
assert.equal(ok({ anthropicKey: "sk-live-abcdefghijklmnopqrstuvwxyz" }), false, "only a Claude key");
assert.equal(ok({ anthropicKey: "sk-ant-short" }), false);
assert.ok(ok({ anthropicKey: null }));
assert.equal(ok({ contactEmail: "not an email" }), false);
assert.ok(ok({ contactEmail: null }));
assert.equal(ok({ discloseText: "x".repeat(301) }), false);
assert.equal(ok({ somethingElse: true }), false, "strict: unknown keys refused");
const dashed = dmAiBrandPatchSchema.parse({ discloseText: `Hi ${String.fromCharCode(0x2014)} this is the assistant ${String.fromCharCode(0x2013)} ask away` });
assert.doesNotMatch(dashed.discloseText!, DASH, "dashes stripped on save");

// ---- 3. the source header ----
assert.deepEqual(sourceHeaders({ sourceHeader: "Authorization", sourceKey: null }), {});
assert.deepEqual(sourceHeaders({ sourceHeader: "Authorization", sourceKey: "abc12345" }), { Authorization: "Bearer abc12345" });
assert.deepEqual(sourceHeaders({ sourceHeader: "Authorization", sourceKey: "Token abc12345" }), { Authorization: "Token abc12345" }, "a key with its own scheme is sent as is");
assert.deepEqual(sourceHeaders({ sourceHeader: "X-Bot-Key", sourceKey: "abc12345" }), { "X-Bot-Key": "abc12345" });

// ---- 4. the scrub ----
const scrubbed = scrubKnowledge({
  cars: [{ name: "Urus", dailyRate: 899, guests: 4, passengers: 5, vin: "X", license_plate: "Y", ownerSplitPercent: 50, mileage: 1000, customerName: "Jo", renter: "Jo" }],
  hourlyRate: 150,
  percentOff: 20,
  revenue: 1,
  partnerPayout: 2,
  commission: 3,
  phone: "305-555-1234",
  note: "Call 305-555-1234 or (305) 555-9876 or write jo@sample.test. Book 2026-12-03 at https://dudrents.com/fleet/urus",
}) as Record<string, any>;
assert.deepEqual(Object.keys(scrubbed.cars[0]), ["name", "dailyRate", "guests", "passengers"], "private keys dropped, guests and passengers kept");
assert.equal(scrubbed.hourlyRate, 150);
assert.equal(scrubbed.percentOff, 20);
for (const k of ["revenue", "partnerPayout", "commission", "phone"]) assert.ok(!(k in scrubbed), `${k} dropped`);
assert.equal(scrubbed.note, "Call [removed] or [removed] or write [removed]. Book 2026-12-03 at https://dudrents.com/fleet/urus", "emails and phones removed, dates and links kept");

// ---- 5. the text the model reads ----
const at = new Date("2026-12-02T15:00:00Z");
const res = (kind: DmKnowledgeResult["kind"], data: unknown, okay = true, label: string = kind): DmKnowledgeResult => ({
  kind,
  url: `https://dudrents.biz/api/bot/${kind}`,
  label,
  ok: okay,
  error: okay ? null : "HTTP 500",
  data,
  fetchedAt: at,
});
const fleet = res(
  "fleet",
  {
    source: "fleet",
    url: "https://dudrents.com/fleet",
    days: 30,
    cars: [
      { slug: "urus", name: "Lamborghini Urus", dailyRate: 899, status: { state: "available", label: "Available now", freeFrom: null }, openDates: ["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-08", "2026-12-10", "2026-12-11"], bookingUrl: "https://dudrents.com/fleet/urus" },
      { slug: "ghost", name: "Rolls-Royce Ghost", dailyRate: 1299, status: { state: "busy", label: "Out on a rental", freeFrom: "2026-12-09" }, openDates: [], bookingUrl: "https://dudrents.com/fleet/ghost" },
    ],
  },
  true,
  "Fleet and availability",
);
const block = knowledgeBlock([fleet, res("promos", null, false, "Specials and promo codes"), res("articles", { url: "https://dudrents.com/blog", posts: [{ title: "x".repeat(13000) }] }, true, "Articles")]);
assert.match(block, /^LIVE SOURCE: Fleet and availability \(from https:\/\/dudrents\.com\/fleet\)$/m);
assert.match(block, /^- Lamborghini Urus \(urus\): \$899\/day\. Available now\. Open in the next 30 days: 2026-12-03 to 2026-12-05, 2026-12-08, 2026-12-10 to 2026-12-11\. Book: https:\/\/dudrents\.com\/fleet\/urus$/m);
assert.match(block, /^- Rolls-Royce Ghost \(ghost\): \$1299\/day\. Out on a rental, free from 2026-12-09\. Open in the next 30 days: none\. Book: https:\/\/dudrents\.com\/fleet\/ghost$/m);
assert.match(block, /^LIVE SOURCE: Specials and promo codes: could not be read just now\.$/m);
const articles = block.split("LIVE SOURCE: Articles")[1]!;
assert.ok(articles.length < 12200 && articles.includes("...(cut)"), "other sources are capped at 12000 characters");
assert.doesNotMatch(block, DASH);

// ---- 6. the links a reply may carry ----
const links = knowledgeLinks([fleet, res("page", { self: "https://dudrents.biz/api/bot/page", text: "see https://dudrents.com/terms#tolls." }), res("promos", { url: "https://down.test" }, false)]);
assert.ok(links.includes("https://dudrents.com/fleet/urus") && links.includes("https://dudrents.com/fleet") && links.includes("https://dudrents.com/terms#tolls"));
assert.ok(!links.some((l) => l.includes("dudrents.biz/api")), "never the source API URLs");
assert.ok(!links.includes("https://down.test"), "only sources that were read");

// ---- 7. a source that is down ----
const down = [res("fleet", null, false, "Fleet and availability"), res("articles", null, false, "Articles")];
assert.deepEqual(knowledgeGap("is the Urus free tomorrow?", down), { kind: "fleet", why: "Fleet and availability could not be read just now" });
assert.deepEqual(knowledgeGap("Do you have a G-Wagon this weekend?", down)?.kind, "fleet");
assert.equal(knowledgeGap("what are your hours?", down), null, "a question that does not need it");
assert.equal(knowledgeGap("is the Urus free tomorrow?", [fleet]), null, "the source was read");
assert.equal(knowledgeGap("any yacht this weekend?", [res("yachts", null, false, "Yacht charters")])?.why, "Yacht charters could not be read just now");

// ---- 8. opt-out ----
for (const t of ["STOP", "Stop.", "stop", " stop!! ", "STOP \u{1F6D1}", "unsubscribe", "Opt out", "opt-out", "stop messaging me", "Stop texting me", "don't message me", "Don\u2019t message me", "do not message me", "Do not contact me.", "leave me alone", "remove me", "No more messages"]) {
  assert.equal(dmAiOptOut(t), true, `opt-out: ${t}`);
}
for (const t of ["can I stop by tomorrow", "what stop is closest", "don't stop", "when does the deal stop", "stop by at 5?", "", null, "Is the Urus available?"]) {
  assert.equal(dmAiOptOut(t), false, `not an opt-out: ${t}`);
}

// ---- 9. the disclosure ----
assert.equal(dmAiDisclosureText("Dud Rents", ""), "Hi, you are chatting with Dud Rents's automated assistant. Ask for a real person anytime.");
assert.equal(dmAiDisclosureText("Dud Rents", "  Automated assistant here.  "), "Automated assistant here.");
assert.doesNotMatch(dmAiDisclosureText("Dud Rents", `Bot ${String.fromCharCode(0x2014)} hi`), DASH);

// ---- 10. fetching, and the one-minute cache ----
const SECRET = "source-key-SECRET-1234";
let hits: Array<{ url: string; auth: string | null }> = [];
let reply: (url: string, signal: AbortSignal | undefined) => Promise<Response> = async () => new Response(JSON.stringify({ cars: [] }), { status: 200, headers: { "content-type": "application/json" } });
const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  hits.push({ url, auth: new Headers(init?.headers).get("authorization") });
  return reply(url, init?.signal ?? undefined);
}) as typeof fetch;
const b = { sources: [{ kind: "fleet" as const, url: "https://dudrents.biz/api/bot/fleet-availability" }, { kind: "promos" as const, url: "https://dudrents.biz/api/bot/knowledge/promos" }], sourceHeader: "Authorization", sourceKey: SECRET };
clearDmKnowledgeCache();
const t0 = new Date("2026-12-02T15:00:00Z");
const later = (ms: number) => new Date(t0.getTime() + ms);
let k = await fetchDmKnowledge("c1", b, { now: t0, fetchImpl: fakeFetch });
assert.equal(hits.length, 2, "every source, in parallel");
assert.equal(hits[0]!.auth, `Bearer ${SECRET}`, "the key goes in the header");
assert.ok(k.results.every((r) => r.ok && r.label && r.fetchedAt === t0));
await fetchDmKnowledge("c1", b, { now: later(59_000), fetchImpl: fakeFetch });
assert.equal(hits.length, 2, "within a minute: the cache");
await fetchDmKnowledge("c2", b, { now: later(59_000), fetchImpl: fakeFetch });
assert.equal(hits.length, 4, "another client has its own cache");
await fetchDmKnowledge("c1", b, { now: later(60_000), fetchImpl: fakeFetch });
assert.equal(hits.length, 6, "after a minute: read again");
await fetchDmKnowledge("c1", b, { now: later(60_001), fetchImpl: fakeFetch, fresh: true });
assert.equal(hits.length, 8, "fresh skips the cache");
// A failure is cached for the minute too, and its message is short and holds no key.
clearDmKnowledgeCache();
hits = [];
reply = async () => new Response(`no ${SECRET}`, { status: 401, headers: { "content-type": "text/plain" } });
k = await fetchDmKnowledge("c1", b, { now: t0, fetchImpl: fakeFetch });
assert.deepEqual(k.results.map((r) => [r.ok, r.error]), [[false, "HTTP 401"], [false, "HTTP 401"]]);
reply = async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
k = await fetchDmKnowledge("c1", b, { now: later(30_000), fetchImpl: fakeFetch });
assert.equal(hits.length, 2, "a failure is cached for the minute");
assert.equal(k.results[0]!.ok, false);
k = await fetchDmKnowledge("c1", b, { now: later(61_000), fetchImpl: fakeFetch });
assert.ok(k.results.every((r) => r.ok), "and read again after it");
const one = { ...b, sources: [b.sources[0]!] };
clearDmKnowledgeCache();
reply = async () => new Response("<html>nope</html>", { status: 200, headers: { "content-type": "text/html" } });
assert.equal((await fetchDmKnowledge("c1", one, { now: t0, fetchImpl: fakeFetch })).results[0]!.error, "not JSON");
clearDmKnowledgeCache();
reply = async () => new Response("{not json", { status: 200, headers: { "content-type": "application/json" } });
assert.equal((await fetchDmKnowledge("c1", one, { now: t0, fetchImpl: fakeFetch })).results[0]!.error, "not JSON");
clearDmKnowledgeCache();
reply = async () => new Response(JSON.stringify({ big: "x".repeat(1_000_001) }), { status: 200, headers: { "content-type": "application/json" } });
assert.equal((await fetchDmKnowledge("c1", one, { now: t0, fetchImpl: fakeFetch })).results[0]!.error, "too large");
clearDmKnowledgeCache();
reply = (_url, signal) =>
  new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
  });
// AbortSignal.timeout's timer does not hold the process open; this one does, until the read gives up.
const awake = setTimeout(() => undefined, 5000);
const slow = (await fetchDmKnowledge("c1", one, { now: t0, fetchImpl: fakeFetch, timeoutMs: 20 })).results[0]!;
clearTimeout(awake);
assert.equal(slow.error, "timed out");
clearDmKnowledgeCache();
reply = async () => {
  throw new Error(`connect ECONNREFUSED with ${SECRET}`);
};
const refused = (await fetchDmKnowledge("c1", one, { now: t0, fetchImpl: fakeFetch })).results[0]!;
assert.equal(refused.error, "could not connect");
assert.equal((await fetchDmKnowledge("c1", { ...b, sources: [] }, { now: t0, fetchImpl: fakeFetch })).results.length, 0);
clearDmKnowledgeCache();

// ---- 11. review fixes: redirects, web pages, phones, the agency guard, prices with sources ----
reply = async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
hits = [];
const moved = (await fetchDmKnowledge("c9", { ...b, sources: [b.sources[0]!] }, { now: t0, fetchImpl: fakeFetch, fresh: true })).results[0]!;
assert.equal(moved.error, "redirected", "a redirect is never followed");
reply = async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
hits = [];
await fetchDmKnowledge("c9", { ...b, sources: [{ kind: "page", url: "https://elsewhere.example/info.json" }] }, { now: t0, fetchImpl: fakeFetch, fresh: true });
assert.equal(hits[0]!.auth, null, "a web page source never gets the key");
assert.equal(scrubKnowledge("Call +44 20 7946 0958 or +49 151 23456789"), "Call [removed] or [removed]", "international numbers too");
assert.deepEqual(scrubKnowledge({ oncePerCustomer: true, customerName: "Ana" }), { oncePerCustomer: true }, "the promo rule survives, a name does not");
const guides = res("articles", { url: "https://dudrents.com/blog", articles: Array.from({ length: 50 }, (_, i) => ({ title: `Guide ${i} about renting an exotic car in Miami for a weekend`, summary: "x".repeat(160), url: `https://dudrents.com/blog/guide-${i}`, topic: "Occasions" })) });
const guideBlock = knowledgeBlock([guides]);
assert.ok(guideBlock.includes("https://dudrents.com/blog/guide-49") && !guideBlock.includes("(cut)"), "all 50 guides fit, one line each");

const turnSettings = dmAiSettingsOf({ enabled: true, handoffTopics: ["price", "custom", "person"] });
const turnBrand = dmAiBrandOf(null, (x) => x);
const turn = (text: string, extra: Partial<typeof turnBrand> = {}, answer = { action: "reply", bubbles: ["Sure."], stage: "engaged", note: "", reason: "" }) => {
  let system = "";
  return dmAiTurn({
    clientId: "turn", brandName: "Dud Rents", handle: "dud.rents_", channel: "Instagram", settings: turnSettings, brand: { ...turnBrand, disclose: false, ...extra },
    text, transcript: `THEM: ${text}`, now: t0, timeZone: "America/New_York", rules: true,
    write: async (sys) => ((system = sys), { text: JSON.stringify(answer), refused: false }),
    needsDisclosure: () => false, fetchImpl: fakeFetch,
  }).then((r) => ({ r, system: () => system }));
};
reply = async () => new Response(JSON.stringify({ url: "https://dudrents.com/fleet", cars: [] }), { status: 200, headers: { "content-type": "application/json" } });
const withSources = { sources: [{ kind: "fleet" as const, url: "https://dudrents.biz/api/bot/fleet-availability" }] };
assert.equal((await turn("How much is the Urus this weekend?")).r.step, "rule", "no sources: the price topic hands off");
const priced = await turn("How much is the Urus this weekend?", withSources);
assert.equal(priced.r.step, "model", "with live sources the listed rates are answered");
assert.doesNotMatch(priced.system(), /handoff" for prices and discounts/, "the prompt drops the price topic with sources");
assert.equal((await turn("Can you knock some off?", withSources)).r.step, "rule", "a custom deal still hands off");
assert.equal((await turn("Is it negotiable?", withSources)).r.step, "rule", "negotiable");
const emailOnly = await turn("how do I email you?", { contactEmail: "tyrone@torerone.com" });
assert.match(emailOnly.system(), /give exactly tyrone@torerone\.com/, "the email alone reaches the prompt");
const okEmail = await turn("email?", { contactEmail: "tyrone@torerone.com" }, { action: "reply", bubbles: ["Email us at tyrone@torerone.com"], stage: "engaged", note: "", reason: "" });
assert.equal(okEmail.r.step === "model" && okEmail.r.decision.action, "reply", "the contact email is not the agency");
for (const said of ["This page is run by Torerone.", "Tyrone will text you back.", "Built on Toreroflow."]) {
  const named = await turn("who runs this?", { contactEmail: "tyrone@torerone.com" }, { action: "reply", bubbles: [said], stage: "engaged", note: "", reason: "" });
  assert.equal(named.r.step === "model" && named.r.decision.action, "handoff", `agency named: ${said}`);
}
for (const t of ["Unsubscribe me", "Stop sending me messages", "stop sending messages", "stop spamming me", "take me off your list", "opt me out", "stop it please", "quit messaging me", "STOP STOP", "Stop pls", "stop now", "stop dm'ing me"]) {
  assert.equal(dmAiOptOut(t), true, `opt-out variant: ${t}`);
}
clearDmKnowledgeCache();

console.log("dmAiKnowledge.check: ok");
