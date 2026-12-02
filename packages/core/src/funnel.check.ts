// L3 (items 22, 23, 24): the lead funnel math and ranking, the views joined
// from Measure's posts, the report's top video by leads (ties, sources, the
// period, the empty state) and the platform footnotes.
import assert from "node:assert/strict";
const EM_DASH = new RegExp(String.fromCharCode(0x2014));
import { buildFunnel, funnelRate, funnelViews, metricFootnotes, sortFunnel, sourceLabel, topVideoByLeads, type FunnelInput } from "./index";

const page = (pageId: string, title: string, views: Record<string, number>, visits: number, leads: number): FunnelInput => ({
  pageId,
  slug: pageId,
  title,
  thumbUrl: null,
  calendarPostId: `post-${pageId}`,
  views,
  visits,
  leads,
});

// ---- item 22: math ----
const rows = buildFunnel([
  page("a", "Alpha", { instagram: 10_000, youtube: 2_000 }, 400, 20),
  page("b", "Bravo", { linkedin: 900 }, 100, 20),
  page("c", "Charlie", { tiktok: 50_000 }, 0, 0),
  page("d", "Delta", {}, 50, 5),
  page("e", "Echo", { instagram: 1_000 }, 10, 30),
]);
const a = rows.find((r) => r.pageId === "a")!;
assert.equal(a.viewsTotal, 12_000, "views summed across platforms");
assert.deepEqual(a.views, { instagram: 10_000, youtube: 2_000 }, "and kept per platform");
assert.equal(a.visitRate, 0.05, "leads / visits");
assert.equal(a.viewRate, 20 / 12_000, "leads / views");
const c = rows.find((r) => r.pageId === "c")!;
assert.equal(c.visitRate, null, "no visits: no rate, never a divide by zero");
const d = rows.find((r) => r.pageId === "d")!;
assert.equal(d.viewRate, null, "no views: no rate");
const e = rows.find((r) => r.pageId === "e")!;
assert.equal(e.visitRate, 1, "a rate never passes 100%");

// ---- ranking by leads, ties share a rank ----
assert.deepEqual(rows.map((r) => r.pageId), ["e", "b", "a", "d", "c"], "most leads first; a tie goes to the better visit rate");
assert.deepEqual(rows.map((r) => r.rank), [1, 2, 2, 4, 5], "equal leads share a rank, the next skips");
assert.deepEqual(sortFunnel(rows, "views", "desc").map((r) => r.pageId), ["c", "a", "e", "b", "d"]);
assert.deepEqual(sortFunnel(rows, "views", "asc").map((r) => r.pageId), ["d", "b", "e", "a", "c"]);
assert.deepEqual(sortFunnel(rows, "visitRate", "desc").map((r) => r.pageId), ["e", "b", "d", "a", "c"], "no rate sorts last");
assert.deepEqual(sortFunnel(rows, "title", "asc").map((r) => r.pageId), ["a", "b", "c", "d", "e"]);
assert.deepEqual(sortFunnel(rows, "rank", "asc").map((r) => r.pageId), rows.map((r) => r.pageId), "rank is the lead order");
assert.deepEqual(sortFunnel(rows, "leads", "desc").map((r) => r.pageId).slice(0, 3), ["e", "b", "a"], "equal leads keep the lead order");
assert.deepEqual(buildFunnel([]), []);

assert.equal(funnelRate(null), "-");
assert.equal(funnelRate(0), "0%");
assert.equal(funnelRate(0.0008), "0.08%");
assert.equal(funnelRate(0.045), "4.5%");
assert.equal(funnelRate(0.2), "20%");

// ---- views from Measure's posts ----
const posts = [
  { platformKey: "instagram:ig1", views: 10_000 },
  { platformKey: "youtube:yt1", views: 2_000 },
  { platformKey: "linkedin:urn:li:share:7", views: 900, byPlatform: [{ platform: "linkedin", views: 900 }] },
  { platformKey: "tiktok:tt1", views: 7, byPlatform: [{ platform: "tiktok", views: 5 }, { platform: "instagram", views: 2 }] },
  { platformKey: null, views: 99 },
];
assert.deepEqual(funnelViews(["instagram:ig1", "youtube:yt1", "linkedin:urn:li:share:7"], posts), { instagram: 10_000, youtube: 2_000, linkedin: 900 }, "the linkedin urn's own colons are kept");
assert.deepEqual(funnelViews(["tiktok:tt1"], posts), { tiktok: 5 }, "a cross-post counts the platform's own views");
assert.deepEqual(funnelViews(["instagram:ig1", "instagram:ig1"], posts), { instagram: 10_000 }, "a key counts once");
assert.deepEqual(funnelViews(["instagram:nope"], posts), {}, "a post Measure does not have adds nothing");

// ---- item 24: top video by leads ----
const from = new Date("2026-11-01T00:00:00Z");
const to = new Date("2026-11-30T23:59:59Z");
const pages = [
  { id: "p1", slug: "alpha", title: "Alpha", thumbUrl: "https://api/x.jpg" },
  { id: "p2", slug: "bravo", title: "Bravo", thumbUrl: null },
  { id: "p3", slug: "charlie", title: "Charlie", thumbUrl: null },
];
const at = (d: number) => new Date(Date.UTC(2026, 10, d, 12));
const leads = [
  { pageId: "p1", createdAt: at(3), source: "instagram" },
  { pageId: "p1", createdAt: at(4), source: "instagram" },
  { pageId: "p1", createdAt: at(5), source: "youtube" },
  { pageId: "p2", createdAt: at(6), source: "linkedin" },
  { pageId: "p2", createdAt: at(7), source: null },
  { pageId: "p2", createdAt: at(8), source: "LinkedIn" },
  { pageId: "p3", createdAt: new Date("2026-10-30T12:00:00Z"), source: "tiktok" },
  { pageId: "p3", createdAt: new Date("2026-10-31T12:00:00Z"), source: "tiktok" },
  { pageId: "p3", createdAt: new Date("2026-10-31T13:00:00Z"), source: "tiktok" },
  { pageId: "p3", createdAt: new Date("2026-10-31T14:00:00Z"), source: "tiktok" },
];
const visits = [
  { pageId: "p1", day: "2026-11-03", count: 60 },
  { pageId: "p2", day: "2026-11-06", count: 30 },
  { pageId: "p2", day: "2026-10-31", count: 500 },
];
const top = topVideoByLeads(pages, leads, visits, from, to)!;
assert.equal(top.pageId, "p2", "three leads each: the better conversion wins the tie (3/30 beats 3/60)");
assert.equal(top.leads, 3);
assert.equal(top.visits, 30, "visits in the period only");
assert.equal(top.rate, 0.1);
assert.deepEqual(top.sources, [{ source: "linkedin", label: "LinkedIn", leads: 2 }, { source: "direct", label: "Direct or unknown", leads: 1 }], "utm_source, case folded, most first");
assert.equal(topVideoByLeads(pages, leads.filter((l) => l.pageId !== "p2"), visits, from, to)!.pageId, "p1", "Charlie's October leads do not count for November");
const tieNoVisits = topVideoByLeads(
  [pages[1]!, pages[0]!],
  [{ pageId: "p1", createdAt: at(3), source: "x" }, { pageId: "p2", createdAt: at(3), source: "x" }],
  [],
  from,
  to,
)!;
assert.equal(tieNoVisits.title, "Alpha", "same leads, no visits on either: the title decides, never the list order");
assert.equal(tieNoVisits.rate, null);
assert.equal(topVideoByLeads(pages, [], visits, from, to), null, "no leads: the empty state");
assert.equal(topVideoByLeads([], leads, visits, from, to), null, "no pages: the empty state");
assert.equal(sourceLabel("x"), "X");
assert.equal(sourceLabel("facebook"), "Facebook");
assert.equal(sourceLabel("newsletter"), "Newsletter");

// ---- item 23: footnotes ----
const notes = metricFootnotes(["instagram", "linkedin", "youtube", "facebook"]);
assert.deepEqual(notes.map((n) => n.label), ["All platforms", "LinkedIn", "LinkedIn", "YouTube", "Instagram"], "one general line, then LinkedIn first; Facebook has none");
assert.match(notes[1]!.text, /at least 2 seconds/, "LinkedIn's member video view, as its API and app count it");
assert.match(notes[1]!.text, /3 seconds/, "and the company page API's 3 seconds, labelled as such");
assert.match(notes[2]!.text, /Impressions.*Members reached/, "impressions vs members reached");
assert.deepEqual(metricFootnotes(["tiktok"]).map((n) => n.label), ["TikTok"], "one platform: no general line");
assert.deepEqual(metricFootnotes(["facebook", "snapchat"]), []);
for (const n of metricFootnotes(["instagram", "linkedin", "youtube", "tiktok"])) {
  assert.equal(EM_DASH.test(n.text), false, "no em dashes in the footnotes");
  assert.ok(n.text.split(/\s+/).length <= 40, `short footnote: ${n.text}`);
}

console.log("funnel.check ok");
