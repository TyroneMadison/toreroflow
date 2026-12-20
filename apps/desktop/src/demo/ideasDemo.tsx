/**
 * Dev-only ideas demo: `vite` then open any app path with ?demo=ideas (add
 * &theme=light). Stubs fetch with
 * placeholder data so the real App renders the ideas screens without an API
 * or a login. main.tsx only loads this behind import.meta.env.DEV, so
 * production builds never contain it.
 */
import React from "react";
import ReactDOM from "react-dom/client";
import App from "../App";
import { THEME_STORAGE_KEY } from "../lib/theme";

const params = new URLSearchParams(location.search);
localStorage.setItem(THEME_STORAGE_KEY, params.get("theme") === "light" ? "light" : "dark");
localStorage.setItem("toreroflow-token", "demo");
localStorage.setItem("toreroflow-selected-client", params.get("brand") ?? "caleb");

const now = Date.now();
const iso = (msFromNow: number) => new Date(now + msFromNow).toISOString();
const DAY = 86_400_000;

const brand = (id: string, name: string, email: string | null) => ({
  id,
  name,
  avatarSeed: id,
  plan: null,
  contactName: null,
  contactEmail: email,
  contactPhone: null,
  handles: null,
  monthlyPriceCents: null,
  billingMode: "calendar",
  createdAt: iso(-200 * DAY),
  workflowCount: 0,
  slug: id,
  sop: null,
  sopUpdatedAt: null,
  trelloLabels: [],
  captionBlock: null,
  captionBlockOn: false,
  captionKeywords: [],
  totalFollowers: 18400,
  accounts: [],
});
const CLIENTS = [brand("caleb", "Caleb", "caleb@cacvmotors.com"), brand("dudley", "Dudley", null), brand("jacoby", "Jacoby", "jr@jacoby.co"), brand("torerone", "Torerone", null)];

const video = (id: string, name: string, durationSec: number) => ({
  id,
  clientId: "caleb",
  name,
  kind: "video",
  slideCount: 0,
  durationSec,
  width: 1080,
  height: 1920,
  status: "ready",
  hasTranscript: true,
  draftCopy: null,
  format: null,
  isRevision: false,
  revisionOfId: null,
  createdAt: iso(-3 * DAY),
  thumbUrl: null,
  coverOffsetMs: null,
  videoUrl: null,
});
const MEDIA = [video("v1", "Urus walkaround.mp4", 42), video("v2", "Dudley track day.mp4", 842)];

const target = (id: string, postId: string, assetName: string, platform: string, status: string, at: number) => ({
  id,
  postId,
  platform,
  status,
  scheduledAt: iso(at),
  publishedAt: status === "posted" ? iso(at) : null,
  error: null,
  remotePostId: null,
  remoteUrl: null,
  assetName,
  // The rest of a calendar row, so the post details panel opens on any of them.
  accountHandle: null as string | null,
  trial: false,
  caption: null as string | null,
  hashtags: [] as string[],
  youtubeTitle: null,
  mediaAssetId: null as string | null,
  queueDismissed: false,
  thumbUrl: null,
  assetKind: "video",
  slideCount: 0,
});
// One trial reel on two Instagram accounts, both posted three hours ago.
const rs5 = (id: string, accountHandle: string) => ({
  ...target(id, "prs5", "RS5 Speeding Deposit - Viral Trial v1.mp4", "instagram", "posted", -3 * 3600_000),
  accountHandle,
  trial: true,
  caption: "Put down a speeding deposit and see what happens next.",
  mediaAssetId: "v1",
});
const POSTS = [
  rs5("rs5a", "dud.rents_"),
  rs5("rs5b", "dudthecarguy"),
  target("t1", "p1", "2021 M3 Competition", "instagram", "posted", -2 * DAY),
  target("t2", "p2", "Urus walkaround", "tiktok", "posted", -5 * DAY),
  target("t3", "p3", "Price drop Friday", "instagram", "failed", -1 * DAY),
  // Ten scheduled for the pause demo (&paused=1 opens it paused).
  ...[3, 6, 22, 26, 31, 46, 50, 55, 70, 74].map((h, i) =>
    target(`s${i}`, `ps${i}`, ["Cayenne reveal", "Weekend lot tour", "AMG GT walk", "Trade-in tips", "M5 cold start", "Sunday drive", "Detail day", "Financing 101", "G-Wagon test", "New arrivals"][i]!, (["instagram", "tiktok", "youtube"] as const)[i % 3]!, "scheduled", h * 3600_000),
  ),
];
let pausedAt: string | null = params.get("paused") === "1" ? iso(-2 * 3600_000) : null;

// 26 posts over the last 90 days, Thursday evenings ahead.
const HISTORY = Array.from({ length: 26 }, (_, i) => {
  const d = new Date(now - (i * 3 + 1) * DAY);
  d.setUTCHours([22, 23, 16, 1, 14][i % 5]!, 0, 0, 0);
  const views = 4000 + ((i * 7919) % 9000) + (i % 5 === 0 ? 12000 : 0);
  return { id: `h${i}`, mediaType: "video", title: `Post ${i}`, publishedAt: d.toISOString(), thumbnailUrl: null, url: null, platforms: ["instagram"], views, likes: 0, comments: 0, shares: 0, byPlatform: [{ platform: "instagram", views }] };
});

const xPosted = new Set([0, 2].map((n) => new Date(now - n * DAY)).map((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function route(path: string, method: string): Response | null {
  if (path === "/auth/me") return json({ id: "u1", email: "toreronee@gmail.com", role: "owner", agencyId: "ag", agencyName: "Torerone" });
  if (path === "/clients") return json(CLIENTS);
  if (/^\/clients\/[^/]+\/media$/.test(path)) return json(MEDIA);
  if (/^\/clients\/[^/]+\/posts$/.test(path)) return json(POSTS);
  if (/^\/clients\/[^/]+\/analytics\/posts$/.test(path)) return json({ posts: HISTORY });
  if (/^\/clients\/[^/]+\/analytics$/.test(path))
    return json({
      client: { id: "caleb", name: "Caleb", plan: null },
      days: 30,
      accounts: [],
      totals: { views: 0, reach: 0, followers: 0, engagementRate: null, avgWatchSec: null, likes: 0, comments: 0, shares: 0 },
      hasData: false,
    });
  if (path.startsWith("/reports/monthly/") && path !== "/reports/monthly/preflight")
    return json({ id: "r1", brandId: "caleb", month: "2026-09", views: 212400, followersGained: 1380, posts: 18, topPostId: "p1", nextMonthPlan: ["M3 launch week", "Two walkarounds", "Price drop Friday"], sentAt: null });
  if (path === "/reports/job-config") return json({ runDay: 1, sender: "Toreronee@gmail.com", recipients: "all_client_profile_emails", killSwitch: false });
  if (path.startsWith("/insights/"))
    return json({
      insights: [
        { dedupeKey: "1", metric: "views", value: 48210, sources: ["instagram", "zernio"], chosenSource: "instagram", platform: "instagram" },
        { dedupeKey: "2", metric: "views", value: 31040, sources: ["tiktok"], chosenSource: "tiktok", platform: "tiktok" },
        { dedupeKey: "3", metric: "views", value: 79250, sources: ["toreroflow"], chosenSource: "toreroflow", platform: "total" },
        { dedupeKey: "4", metric: "likes", value: 3120, sources: ["instagram"], chosenSource: "instagram", platform: "instagram" },
        { dedupeKey: "5", metric: "likes", value: 2210, sources: ["tiktok", "zernio"], chosenSource: "tiktok", platform: "tiktok" },
        { dedupeKey: "6", metric: "likes", value: 5330, sources: ["toreroflow"], chosenSource: "toreroflow", platform: "total" },
      ],
      unavailable: [{ source: "zernio", reason: "the Analytics add-on is not on this Zernio plan" }],
    });
  if (path === "/failed-posts")
    return json({
      count: 3,
      items: [
        { postTargetId: "t1", brandId: "caleb", platform: "youtube", error: "Publishing failed due to max retries reached", reason: "YouTube did not take the upload", action: "retry", advice: "Retry now", scheduledAt: iso(-2 * DAY) },
        { postTargetId: "t3", brandId: "caleb", platform: "instagram", error: "OAuthException 190", reason: "The Instagram login expired", action: "reconnect", advice: "Reconnect Instagram, then retry", scheduledAt: iso(-DAY) },
        { postTargetId: "t2", brandId: "caleb", platform: "tiktok", error: "spam_risk_too_many_posts", reason: "TikTok paused uploads for today", action: "retry", advice: "Retry after 6 PM ET", scheduledAt: iso(-5 * DAY) },
      ],
    });
  if (/^\/failed-posts\/[^/]+\/retry$/.test(path)) return json({ outcome: "already_live" });
  // Re-upload, as the API answers it: a posted platform gets a new post now, anything else goes now.
  const reup = /^\/posts\/targets\/([^/]+)\/reupload$/.exec(path)?.[1];
  if (reup && method === "POST") {
    const t = POSTS.find((p) => p.id === reup);
    if (!t) return json({ error: "target not found" }, 404);
    if (t.status === "publishing") return json({ error: "already publishing", detail: "This post is uploading right now. Wait for it to finish, then re-upload it if you still need to." }, 409);
    const at = iso(0);
    if (t.status === "posted" || t.status === "reminded") {
      const copy = { ...t, id: `${t.id}-re${POSTS.length}`, postId: `${t.postId}-re${POSTS.length}`, status: "scheduled", scheduledAt: at, publishedAt: null };
      POSTS.push(copy);
      return json({ id: copy.id, postId: copy.postId, mode: "copied", scheduledAt: at }, 201);
    }
    const mode = t.status === "failed" ? "requeued" : "moved";
    Object.assign(t, { status: "scheduled", scheduledAt: at, error: null });
    return json({ id: t.id, postId: t.postId, mode, scheduledAt: at });
  }
  if (/^\/failed-posts\/[^/]+\/dismiss$/.test(path)) return json({ dismissed: 1 });
  if (path === "/failed-posts/dismiss") return json({ dismissed: 2 });
  if (/^\/brands\/[^/]+\/x-posted$/.test(path)) return json({ dates: [...xPosted] });
  const xDay = /^\/brands\/[^/]+\/x-posted\/(.+)$/.exec(path)?.[1];
  if (xDay && method === "PUT") {
    if (!xPosted.delete(xDay)) xPosted.add(xDay);
    return json({ date: xDay, posted: xPosted.has(xDay) });
  }
  if (/^\/brands\/[^/]+\/pause$/.test(path)) {
    if (method === "POST") pausedAt = iso(0);
    return json({ paused: pausedAt !== null, pausedAt, held: 10 });
  }
  if (/^\/brands\/[^/]+\/resume$/.test(path)) {
    pausedAt = null;
    return json({ paused: false, moved: 0, held: 10, delta: 0, from: null, to: null });
  }
  if (path === "/alerts") return json({ alerts: [] });
  if (path === "/reports/unseen") return json({ message: null });
  if (/^\/clients\/[^/]+\/results$/.test(path)) return json({ error: "Not in the demo" }, 404);
  if (path === "/reports/publishing") return json({ configured: false, reason: "Demo data, publishing is off.", clients: [] });
  return null;
}

// Run with VITE_API_URL= (empty) so the API is this origin and data: images
// survive fileUrl(); Vite's own requests still pass through.
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  if (/^\/(src|node_modules|@)/.test(url.pathname)) return realFetch(input, init);
  const method = (init?.method ?? "GET").toUpperCase();
  if (url.pathname === "/health") return json({ status: "ok" });
  // Anything else gets an empty answer, so screens outside the ideas set stay quiet.
  return route(url.pathname, method) ?? json(method === "GET" ? [] : { ok: true });
};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
