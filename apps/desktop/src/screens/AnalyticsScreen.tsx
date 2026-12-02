import { useEffect, useMemo, useRef, useState } from "react";
import {
  followsMeasurable,
  dmsMeasurable,
  reportsSaves,
  sumReported,
  ZERO_IS_UNMEASURED,
  type MetricName,
} from "@toreroflow/core";
import Pf from "../components/Pf";
import DataProvenance from "../components/DataProvenance";
import { useToast } from "../components/Toasts";
import {
  api,
  type PostTargetInfo,
  fileUrl,
  type AccountAnalytics,
  type ClientAnalytics,
  type ClientPost,
  type ClientResults,
} from "../lib/api";
import ViewsChart from "../components/ViewsChart";
import AnalyticsHero, { AnalyticsTabs } from "../components/analytics/AnalyticsHero";
import { QueueCard, ReachCard } from "../components/analytics/AnalyticsPanels";
import { fmt, fmtDate, fmtDay, fmtDur, gain, thumb } from "../components/analytics/fmt";
import AnalyticsPhone from "../components/analytics/AnalyticsPhone";
import LeadFunnel from "../components/analytics/LeadFunnel";
import { isOwnBrand } from "@toreroflow/core";
import { useIsPhone } from "../lib/phone";
import { queueRows } from "../lib/queue";
import { Empty, ErrorState, Loading } from "../components/states";
import { clientAvatarUrl } from "../lib/avatar";
import { openExternal } from "../lib/external";
import { PF_ID, PLATFORM_LABELS, type Platform } from "../lib/platforms";
import { setQuery, useRoute, type Range } from "../lib/routes";
import { buildTier, scopeToPlatform, type ViewTier } from "../lib/viewTiers";
import { watchHours } from "../lib/watchTime";
import { useAppState } from "../state/AppState";

const PLATFORM_COLOR: Record<Platform, string> = {
  instagram: "#d62976",
  tiktok: "#25f4ee",
  youtube: "#ff4237",
  snapchat: "#ffe600",
  facebook: "#1877f2",
  linkedin: "#0a66c2",
  x: "#e7e9ea",
};

const color = (p: string): string => PLATFORM_COLOR[p as Platform] ?? "#FA614B";

/**
 * A measured total, or a dash.
 *
 * Null means nothing in the period is on a platform that reports the metric.
 * Zero means something is and it sent no number, which for reach is no more a
 * result than a zero watch time: a post with views did not reach nobody. Saves
 * and clicks are deliberately outside that rule, so a genuine zero still prints
 * as 0 for them. See ZERO_IS_UNMEASURED in packages/core.
 */
function shown(metric: MetricName, total: number | null): string {
  if (total == null || (total === 0 && ZERO_IS_UNMEASURED.has(metric))) return "-";
  return fmt(total);
}

/** Views summed across accounts per calendar day, oldest first. */
function mergedViewHistory(data: ClientAnalytics): Array<{ day: string; views: number }> {
  const byDay = new Map<string, number>();
  for (const account of data.accounts) {
    for (const point of account.history) {
      const day = new Date(point.capturedAt).toISOString().slice(0, 10);
      byDay.set(day, (byDay.get(day) ?? 0) + (point.views ?? 0));
    }
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, views]) => ({ day, views }));
}

function GainRows({ accounts, label }: { accounts: AccountAnalytics[]; label: string }) {
  if (!accounts.length) {
    return (
      <div className="empty" style={{ padding: "12px 8px" }}>
        <b>Nothing connected</b>
        <p>{label} appear once an account is connected.</p>
      </div>
    );
  }
  return (
    <div className="angain">
      {accounts.map((a) => {
        const d = gain(a);
        return (
          <div className="arow" key={a.id}>
            <Pf p={PF_ID[a.platform]} size="sm" />
            <div className="who">
              <b>{a.displayName ?? `@${a.handle}`}</b>
              <span>@{a.handle}</span>
            </div>
            <span className="cur">{fmt(a.followers)}</span>
            <span className={`delta ${d == null || d === 0 ? "flat" : d > 0 ? "up" : "down"}`}>
              {d == null ? "-" : d > 0 ? `+${fmt(d)}` : fmt(d)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Everything the client has had since joining, in one card.
 *
 * Views count only posts the app published, so that number is the agency's
 * work. Follower change is the whole account, labelled as such, because a
 * client also posts on their own and the card should never claim that.
 */
function SinceJoining({ clientId, reloadKey }: { clientId: string; reloadKey: number }) {
  const [r, setR] = useState<ClientResults | null>(null);
  useEffect(() => {
    let cancelled = false;
    setR(null);
    api
      .get<ClientResults>(`/clients/${clientId}/results`)
      .then((res) => !cancelled && setR(res))
      .catch(() => !cancelled && setR(null));
    return () => {
      cancelled = true;
    };
  }, [clientId, reloadKey]);
  if (!r) return null;

  const { views } = r;
  const partial = views.reporting < views.posts;
  return (
    <div className="card glass ansince">
      <div className="rowhead" style={{ marginBottom: 0 }}>
        <div>
          <h3>Since joining</h3>
          <div className="sub">
            {fmtDate(r.joinedAt)} · {r.days} {r.days === 1 ? "day" : "days"} with Torerone
          </div>
        </div>
      </div>
      <div className="ankpis">
        <div className="kpi glass">
          <div className="lab">Posts published</div>
          <div className="val">{r.published.posts.toLocaleString()}</div>
          <span className="foot">
            from {r.published.videos} {r.published.videos === 1 ? "video" : "videos"}
            {r.published.carousels > 0 &&
              ` and ${r.published.carousels} ${r.published.carousels === 1 ? "carousel" : "carousels"}`}
          </span>
        </div>
        <div className="kpi glass">
          <div className="lab">Views on those posts</div>
          <div className="val">{views.reporting ? fmt(views.total) : "-"}</div>
          <span className="foot">
            {views.reporting === 0
              ? r.published.posts
                ? "counts arrive with the nightly sync"
                : "nothing published yet"
              : partial
                ? `${views.reporting} of ${views.posts} posts reporting`
                : `all ${views.posts} posts reporting`}
          </span>
        </div>
        <div className="kpi glass">
          <div className="lab">Best post</div>
          <div className="val">{views.best ? fmt(views.best.views) : "-"}</div>
          <span className="foot best" title={views.best?.title}>
            {views.best ? (
              <>
                <Pf p={PF_ID[views.best.platform as Platform]} size="sm" />{" "}
                {views.best.url ? (
                  <a
                    className="link"
                    onClick={(e) => {
                      e.preventDefault();
                      void openExternal(views.best!.url!);
                    }}
                    href={views.best.url}
                  >
                    {views.best.title}
                  </a>
                ) : (
                  views.best.title
                )}
              </>
            ) : (
              "appears once views come in"
            )}
          </span>
        </div>
        <div className="kpi glass">
          <div className="lab">Average per post</div>
          <div className="val">{views.reporting ? fmt(Math.round(views.total / views.reporting)) : "-"}</div>
          <span className="foot">views, across the posts reporting</span>
        </div>
      </div>
      {r.accounts.length > 0 && (
        <div className="angain sincegrid">
          {r.accounts.map((a) => {
            const f = a.followers;
            const noun = a.platform === "youtube" ? "subscribers" : "followers";
            // A count that stopped updating says when it was last true.
            const stale =
              f != null && Date.now() - new Date(`${f.nowOn}T12:00:00`).getTime() > 2 * 86_400_000;
            return (
              <div className="arow" key={`${a.platform}:${a.handle}`}>
                <Pf p={PF_ID[a.platform]} size="sm" />
                <div className="who">
                  <b>@{a.handle}</b>
                  <span>
                    {f
                      ? `${f.start.toLocaleString()} to ${f.now.toLocaleString()} ${noun} since ${fmtDay(f.startOn)}${stale ? `, as of ${fmtDay(f.nowOn)}` : ""}`
                      : `${noun}: not enough history yet`}
                  </span>
                </div>
                {f && (
                  <span className={`delta ${f.change > 0 ? "up" : f.change < 0 ? "down" : "flat"}`}>
                    {f.change > 0 ? "+" : ""}
                    {f.pct != null ? `${f.pct}%` : fmt(f.change)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="sub" style={{ marginTop: 12 }}>
        Views are each platform's own count for posts published through Toreroflow
        {r.viewsCountedAt ? `, last counted ${fmtDate(r.viewsCountedAt)}` : ""}. Follower change
        covers the whole account, including anything posted outside the app.
      </div>
    </div>
  );
}

/**
 * A lifetime view-tier board.
 *
 * Ranks every video the client has, whatever range is selected, because a
 * 1M+ club is a record rather than a window. `rangeLabel` describes the
 * selection so the momentum line can say what "recently" means.
 */
function RankCard({
  title,
  range,
  tier,
  rangeLabel,
}: {
  title: string;
  range: string;
  tier: ViewTier;
  rangeLabel: string;
}) {
  const { posts, total, addedInRange } = tier;
  return (
    <div className="card glass">
      <h3>{title}</h3>
      <div className="sub">{range}</div>
      {total > 0 && (
        <div className="rankmeta">
          {total} all time
          {addedInRange > 0 && <span className="up"> · {addedInRange} in {rangeLabel}</span>}
        </div>
      )}
      {posts.length ? (
        posts.map((p, i) => (
          <div className="rrow" key={p.id} title={p.title}>
            <span className="n">{i + 1}</span>
            <Pf p={PF_ID[p.platforms[0] ?? "instagram"]} size="sm" />
            <span className="t">{p.title}</span>
            <span className="v">{fmt(p.views)}</span>
          </div>
        ))
      ) : (
        <div className="empty" style={{ padding: "12px 8px" }}>
          <b>Nothing here yet</b>
          <p>Rows appear as videos cross the threshold.</p>
        </div>
      )}
    </div>
  );
}

export default function AnalyticsScreen({ onOpenConnect }: { onOpenConnect?: () => void }) {
  const { clients, selectedClient, selectClient } = useAppState();
  const toast = useToast();
  const isPhone = useIsPhone();
  const [data, setData] = useState<ClientAnalytics | null>(null);
  const [posts, setPosts] = useState<ClientPost[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  /** null means every day the provider has, not an arbitrary window. Lives
   *  in ?range so a link reopens the same period. */
  const { range } = useRoute();
  const rangeDays = range === "all" ? null : (range ?? 30);
  const setRangeDays = (d: number | null) => setQuery({ range: d === null ? "all" : (d as Range) });
  const [tab, setTab] = useState<string>("all");
  const dropRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!dropRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  useEffect(() => {
    if (!selectedClient) {
      setData(null);
      setPosts(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    Promise.all([
      api.get<ClientAnalytics>(`/clients/${selectedClient.id}/analytics`),
      api.get<{ posts: ClientPost[] }>(`/clients/${selectedClient.id}/analytics/posts`),
    ])
      .then(([a, p]) => {
        if (cancelled) return;
        setData(a);
        setPosts(p.posts);
      })
      .catch(() => {
        if (cancelled) return;
        setData(null);
        setPosts(null);
        setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedClient, reloadKey]);

  // Posting queue: the same scheduled posts Upload and Schedule shows.
  const [queuePosts, setQueuePosts] = useState<PostTargetInfo[] | null>(null);
  const [queueLoading, setQueueLoading] = useState(false);
  useEffect(() => {
    if (!selectedClient) return;
    let live = true;
    setQueueLoading(true);
    api
      .get<PostTargetInfo[]>(`/clients/${selectedClient.id}/posts`)
      .then((r) => live && setQueuePosts(r))
      .catch(() => live && setQueuePosts(null))
      .finally(() => live && setQueueLoading(false));
    return () => {
      live = false;
    };
  }, [selectedClient, reloadKey]);
  const queue = queuePosts ? queueRows(queuePosts, 5) : [];

  /** Drop the server's cached post list, then refetch everything live. */
  const refresh = async () => {
    if (!selectedClient || refreshing) return;
    setRefreshing(true);
    try {
      await api.post(`/clients/${selectedClient.id}/analytics/refresh`, {});
      setReloadKey((k) => k + 1);
    } catch (err) {
      // Silence here would leave stale numbers looking freshly pulled.
      toast.fail("Could not refresh the analytics", err);
    } finally {
      setRefreshing(false);
    }
  };

  /**
   * Builds the same monthly report the Reports screen produces, for the
   * month that just ended. Deliberately not a second report design: one
   * client-facing document, one look.
   */
  const exportReport = async () => {
    if (!selectedClient) return;
    setExporting(true);
    try {
      const now = new Date();
      const m = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const month = `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`;
      const res = await api.post<{ url: string }>(
        `/clients/${selectedClient.id}/reports?month=${month}`,
        {},
      );
      const url = fileUrl(res.url);
      if (url) await openExternal(url);
    } catch (err) {
      toast.fail("Could not export the report", err);
    } finally {
      setExporting(false);
    }
  };

  const everyPost = posts ?? [];
  const accountsAll = data?.accounts ?? [];
  const connectedPlatformList = [
    ...new Set(accountsAll.map((a) => a.platform as string)),
  ];
  // One tab per platform, until a platform has two connected accounts; then
  // one tab per account, labeled by handle, because "Facebook" stops naming
  // one thing the moment there are two Facebooks.
  const platformTabs = connectedPlatformList.flatMap((p) => {
    const accs = accountsAll.filter((a) => a.platform === p);
    if (accs.length <= 1) {
      return [{ key: p, platform: p, accountId: null as string | null, label: PLATFORM_LABELS[p as Platform] ?? p }];
    }
    return accs.map((a) => ({
      key: `${p}::${a.id}`,
      platform: p,
      accountId: a.id as string | null,
      label: `${PLATFORM_LABELS[p as Platform] ?? p} @${a.handle}`,
    }));
  });
  const activeTab = platformTabs.find((t) => t.key === tab) ?? null;
  // A brand switch, or a platform growing its second account, can leave the
  // selected key pointing at a tab that no longer exists; every figure on the
  // screen would filter on a key nothing matches and render empty. Overall is
  // always true, so it is where a dead key lands.
  useEffect(() => {
    if (tab !== "all" && data && !platformTabs.some((t) => t.key === tab)) setTab("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, data, platformTabs.map((t) => t.key).join("|")]);
  const tabPlatform = activeTab?.platform ?? tab;
  const tabAccountId = activeTab?.accountId ?? undefined;
  const activePlatforms = tab === "all" ? connectedPlatformList : [tabPlatform];

  /** Oldest publish date the provider gave us, for honest "all time" labels. */
  const earliest = everyPost.reduce<string | null>(
    (min, p) => (min === null || p.publishedAt < min ? p.publishedAt : min),
    null,
  );

  /**
   * The most recent moment any platform refreshed a number on this screen.
   *
   * The newest rather than the oldest, because the line reads "last updated"
   * and that is what it means. Null when nothing carried a timestamp at all, so
   * the footer prints no date rather than implying the figures are current.
   */
  const lastRefreshedAt = useMemo(() => {
    let newest = 0;
    for (const post of everyPost) {
      const t = post.metricsUpdatedAt ? new Date(post.metricsUpdatedAt).getTime() : 0;
      if (Number.isFinite(t) && t > newest) newest = t;
    }
    return newest ? new Date(newest) : null;
  }, [everyPost]);

  // Range and platform tab narrow every figure on the screen together.
  const cutoff = rangeDays == null ? 0 : Date.now() - rangeDays * 86_400_000;
  const all = scopeToPlatform(
    everyPost.filter((p) => new Date(p.publishedAt).getTime() >= cutoff),
    tabPlatform,
    tabAccountId,
  );

  // The tier boards below rank the whole catalogue instead, following the
  // platform tab but never the range. They were built from `all`, so on the
  // default thirty day window a client with six million-view videos saw an
  // empty 1M+ club: the newest of those videos is nine months old.
  const lifetime = scopeToPlatform(everyPost, tabPlatform, tabAccountId);
  const rangeLabel = rangeDays == null ? "all time" : `${rangeDays}d`;
  const accounts = accountsAll.filter(
    (a) => tab === "all" || (tabAccountId ? a.id === tabAccountId : a.platform === tabPlatform),
  );
  const ytAccounts = accounts.filter((a) => a.platform === "youtube");
  const otherAccounts = accounts.filter((a) => a.platform !== "youtube");

  const totalViews = all.reduce((s, p) => s + p.views, 0);
  const hoursWatched = watchHours(all);
  const subscribers = ytAccounts.reduce((s, a) => s + (a.followers ?? 0), 0);
  const followers = otherAccounts.reduce((s, a) => s + (a.followers ?? 0), 0);

  const kpis = [
    { label: "Views", value: fmt(all.length ? totalViews : (data?.totals.views ?? null)) },
    { label: "Watch time · hrs", value: hoursWatched != null ? fmt(hoursWatched) : "-" },
    { label: "Subscribers", value: ytAccounts.length ? fmt(subscribers) : "-" },
    { label: "Followers", value: otherAccounts.length ? fmt(followers) : "-" },
  ];

  /*
   * Engagement over the selected range.
   *
   * Every optional figure below is totalled over the per-platform entries
   * rather than the post-level fields, because a platform can be missing from
   * METRIC_REPORTED_BY for two different reasons: it sends nothing, or it sends
   * a number we suppress on purpose. Instagram impressions are the second kind,
   * they mirror views, so summing the post totals of a period containing any
   * Facebook post would print every Instagram view inside the Impressions box.
   */
  const perPlatform = all.flatMap((p) => p.byPlatform);
  const totalSaves = sumReported("saves", perPlatform, (b) => b.saves);
  const totalComments = all.reduce((s, p) => s + p.comments, 0);
  const totalShares = all.reduce((s, p) => s + p.shares, 0);
  const totalReach = sumReported("reach", perPlatform, (b) => b.reach);
  // Reach ring: no goal exists anywhere, so it measures against the period
  // before this one (same length). All-time has no previous period.
  const prevReach =
    rangeDays == null
      ? null
      : sumReported(
          "reach",
          scopeToPlatform(
            everyPost.filter((p) => {
              const t = new Date(p.publishedAt).getTime();
              return t >= cutoff - rangeDays * 86_400_000 && t < cutoff;
            }),
            tabPlatform,
            tabAccountId,
          ).flatMap((p) => p.byPlatform),
          (b) => b.reach,
        );
  const totalImpressions = sumReported("impressions", perPlatform, (b) => b.impressions);
  const totalClicks = sumReported("clicks", perPlatform, (b) => b.clicks);
  /*
   * Followers gained is reported by nobody today. The provider carries the
   * field and has only ever sent zero, on every post of every platform, so a
   * row of zeros would read as "this video won you nobody" when the truth is
   * that it was never measured. Shown only once a real number arrives.
   */
  const followsReported = followsMeasurable(all);
  const totalFollows = all.reduce((s, p) => s + p.follows, 0);
  /*
   * DMs from comment-to-DM campaigns, summed over the videos that had one.
   *
   * Only campaigned videos contribute, and a video with a campaign that nobody
   * triggered contributes its real zero. Videos without a campaign are skipped
   * entirely rather than counted as zeros, which is what keeps the average
   * honest when one video out of forty is running a campaign.
   */
  const dmsReported = dmsMeasurable(all);
  const campaigned = all.filter((p) => p.dms != null);
  const totalDms = campaigned.reduce((s, p) => s + (p.dms ?? 0), 0);
  const totalDmClicks = campaigned.reduce(
    (s, p) => (p.dmClicks == null ? s : s + p.dmClicks),
    0,
  );
  const anyDmClicks = campaigned.some((p) => p.dmClicks != null);

  const engagement = [
    { label: "Saves", value: shown("saves", totalSaves) },
    { label: "Comments", value: fmt(totalComments) },
    { label: "Shares", value: fmt(totalShares) },
    { label: "Reach", value: shown("reach", totalReach) },
    { label: "Impressions", value: shown("impressions", totalImpressions) },
    { label: "Link clicks", value: shown("clicks", totalClicks) },
  ];

  // Upload counts per trailing window, across every connected platform.
  const uploadsSince = (days: number) => {
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    return all.filter((p) => new Date(p.publishedAt).getTime() >= cutoff).length;
  };
  const uploadCounts = [30, 60, 90].map((d) => ({ days: d, count: uploadsSince(d) }));

  // Pie: views share per platform across every post.
  const pieMap = new Map<string, number>();
  for (const p of all) {
    for (const b of p.byPlatform) {
      if (b.views > 0) pieMap.set(b.platform, (pieMap.get(b.platform) ?? 0) + b.views);
    }
  }
  const pie = [...pieMap.entries()].map(([platform, views]) => ({ platform, views }));
  const pieTotal = pie.reduce((s, m) => s + m.views, 0);
  const C = 2 * Math.PI * 54;
  let pieOffset = 0;
  const pieSegs = pie.map((m) => {
    const frac = m.views / pieTotal;
    const seg = { ...m, frac, dash: frac * C, offset: -pieOffset };
    pieOffset += frac * C;
    return seg;
  });

  // Per-video bars: the 10 most recent, chronological left to right.
  const barPosts = all.slice(0, 10).reverse();
  const maxBar = Math.max(1, ...barPosts.map((p) => p.views));

  const last10 = all.slice(0, 10);
  const mostViewed = [...all].sort((a, b) => b.views - a.views).slice(0, 8);
  /*
   * Carousels, most recent first. mediaType comes from the provider, so
   * carousels posted natively on the platform count too, not just ones made
   * through the app. Single images stay out: one Facebook photo is not a
   * carousel and listing it as one would pad the section.
   */
  const carousels = all
    .filter((p) => p.mediaType === "carousel")
    .sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : -1))
    .slice(0, 8);
  // Tier counts: all time, plus how many joined in the last 30 days.
  const cutoff30 = Date.now() - 30 * 86_400_000;
  const tier1m = buildTier(lifetime, 1_000_000, null, cutoff30);
  const tier100k = buildTier(lifetime, 100_000, 1_000_000, cutoff30);
  const tier10k = buildTier(lifetime, 10_000, 100_000, cutoff30);

  const history = data ? mergedViewHistory(data) : [];
  const maxViews = Math.max(1, ...history.map((h) => h.views));
  const chartPoints = history.map((h, i) => {
    const x = history.length > 1 ? (i / (history.length - 1)) * 720 : 360;
    const y = 220 - (h.views / maxViews) * 185;
    return `${Math.round(x)},${Math.round(y)}`;
  });

  const avatar = selectedClient ? clientAvatarUrl(selectedClient) : null;
  const connectedPlatforms = selectedClient
    ? selectedClient.accounts.filter((a) => a.status === "connected")
    : [];

  // A brand switch keeps the previous figures up while the next load runs,
  // so only a first load with nothing to show is a loading screen.
  const state = !selectedClient
    ? "empty"
    : failed
      ? "error"
      : loading && !data
        ? "loading"
        : "ready";

  // Phone (mobile pass): the same figures, laid out per the phone mockup. The
  // brand comes from the app bar's brand pill, so there is no brand dropdown.
  if (isPhone) {
    return (
      <AnalyticsPhone
        state={state}
        client={selectedClient}
        clientIndex={Math.max(0, clients.findIndex((c) => c.id === selectedClient?.id))}
        reloadKey={reloadKey}
        onOpenConnect={onOpenConnect}
        onRetry={() => setReloadKey((k) => k + 1)}
        refresh={() => void refresh()}
        refreshing={refreshing}
        exportReport={() => void exportReport()}
        exporting={exporting}
        loading={loading}
        tab={tab}
        setTab={setTab}
        tabs={platformTabs}
        rangeDays={rangeDays}
        setRangeDays={setRangeDays}
        earliest={earliest}
        rangeLabel={rangeLabel}
        platforms={connectedPlatforms.map((a) => a.platform)}
        stats={kpis}
        shares={pieSegs}
        shareTotal={pieTotal}
        reach={totalReach}
        prevReach={prevReach}
        posts={all}
        funnelPosts={posts}
        chartPlatforms={activePlatforms}
        mostViewed={mostViewed}
        tiers={[tier1m, tier100k, tier10k]}
        carousels={carousels}
        queue={queue}
        queueLoading={queueLoading}
        engagement={engagement}
        follows={followsReported ? totalFollows : null}
        dms={dmsReported ? { sent: totalDms, opens: anyDmClicks ? totalDmClicks : null, videos: campaigned.length } : null}
        savesNote={totalSaves === null}
        uploads={uploadCounts}
        accounts={accounts}
        allAccounts={accountsAll}
        refreshedAt={lastRefreshedAt}
      />
    );
  }

  return (
    <section className="screen active" data-screen="analytics" data-state={state}>
      <div className="topbar">
        <div className="h">
          <h2>{selectedClient ? selectedClient.name : "Analytics"}</h2>
          <p className="an6-hidden">
            {selectedClient
              ? `${selectedClient.name} · ${tab === "all" ? "all platforms" : (activeTab?.label ?? tab)} · ${
                  rangeDays == null
                    ? earliest
                      ? `all history since ${fmtDate(earliest)}`
                      : "all history"
                    : `last ${rangeDays} days`
                }`
              : "Pick a brand to see its analytics."}
          </p>
        </div>
        <div className="branddrop" ref={dropRef} style={{ marginLeft: "auto" }}>
          <button className="btn ghost" onClick={() => setMenuOpen((o) => !o)} data-testid="analytics.brand">
            {selectedClient ? selectedClient.name : "Pick a brand"}
            <svg style={{ width: 14, height: 14 }}>
              <use href="#i-chev" />
            </svg>
          </button>
          {menuOpen && (
            <div className="brandmenu glass">
              {clients.map((client) => (
                <div
                  key={client.id}
                  className={`bm-item${client.id === selectedClient?.id ? " on" : ""}`}
                  onClick={() => {
                    selectClient(client.id);
                    setMenuOpen(false);
                  }}
                >
                  <div
                    className="avatar"
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 8,
                      fontSize: 10,
                      overflow: "hidden",
                      background: "linear-gradient(135deg,#FA614B,#FF9A73)",
                    }}
                  >
                    {clientAvatarUrl(client) ? (
                      <img
                        src={clientAvatarUrl(client)!}
                        alt=""
                        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                      />
                    ) : (
                      (client.avatarSeed ?? client.name.slice(0, 2).toUpperCase())
                    )}
                  </div>
                  {client.name}
                </div>
              ))}
              {clients.length === 0 && (
                <div className="bm-item" style={{ cursor: "default", color: "var(--txt-3)" }}>
                  No brands yet
                </div>
              )}
              {onOpenConnect && (
                <div
                  className="bm-item bm-add"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenConnect();
                  }}
                >
                  + Enroll a client
                </div>
              )}
            </div>
          )}
        </div>
        <button
          className="btn ghost"
          disabled={!selectedClient || refreshing || loading}
          title="Pull the newest uploads and numbers from every platform"
          onClick={() => void refresh()}
          data-testid="analytics.refresh"
        >
          <svg className={refreshing ? "spin" : undefined}>
            <use href="#i-refresh" />
          </svg>{" "}
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
        <button
          className="btn"
          disabled={!selectedClient || exporting}
          onClick={() => void exportReport()}
          data-testid="analytics.export"
        >
          <svg>
            <use href="#i-dl" />
          </svg>{" "}
          {exporting ? "Building…" : "Export report"}
        </button>
      </div>
      <div className="stage">
        {!selectedClient ? (
          <Empty
            screen="analytics"
            title="No brand selected"
            hint="Pick a brand from the dropdown above, or enroll one to get started."
          />
        ) : state === "error" ? (
          <ErrorState
            screen="analytics"
            message="Could not load the analytics for this brand."
            onRetry={() => setReloadKey((k) => k + 1)}
          />
        ) : state === "loading" ? (
          <Loading screen="analytics" label="Loading the analytics" />
        ) : (
          <>
            <AnalyticsTabs />
            <div className="anbar">
              <div className="antabs">
                <div
                  className={`antab${tab === "all" ? " on" : ""}`}
                  onClick={() => setTab("all")}
                >
                  Overall
                </div>
                {platformTabs.map((t) => (
                  <div
                    key={t.key}
                    className={`antab${tab === t.key ? " on" : ""}`}
                    style={tab === t.key ? { boxShadow: `inset 0 0 0 1px ${color(t.platform)}` } : undefined}
                    onClick={() => setTab(t.key)}
                  >
                    <Pf p={PF_ID[t.platform as Platform]} size="sm" />
                    {t.label}
                  </div>
                ))}
              </div>
              <div className="seg anrange">
                {/* 7d matches the weekly period on the client report, so a
                    number quoted on a call is the same number the client is
                    looking at. */}
                {[7, 30, 60, 90].map((d) => (
                  <span
                    key={d}
                    className={rangeDays === d ? "on" : ""}
                    onClick={() => setRangeDays(d)}
                    data-testid={`analytics.range.${d}`}
                  >
                    {d}d
                  </span>
                ))}
                <span
                  className={rangeDays === null ? "on" : ""}
                  data-testid="analytics.range.all"
                  title={
                    earliest
                      ? `Everything the provider holds, back to ${fmtDate(earliest)}`
                      : "Everything the provider holds"
                  }
                  onClick={() => setRangeDays(null)}
                >
                  All
                </span>
              </div>
            </div>

            <div className="an6-grid">
            <AnalyticsHero
              name={selectedClient.name}
              avatar={avatar}
              initials={selectedClient.avatarSeed ?? selectedClient.name.slice(0, 1).toUpperCase()}
              platforms={connectedPlatforms.map((a) => a.platform)}
              stats={kpis}
              shares={pieSegs.map((sg) => ({ platform: sg.platform, frac: sg.frac }))}
              loading={loading}
            />

            <SinceJoining clientId={selectedClient.id} reloadKey={reloadKey} />

            <ReachCard
              reach={totalReach}
              previous={prevReach}
              rangeLabel={rangeLabel}
              loading={loading}
            />

            <div className="anwrap">
              {/* left column */}
              <div className="ancol">
                <div id="an-platforms" className="card glass">
                  <h3>Views breakdown</h3>
                  <div className="sub" style={{ marginBottom: 14 }}>
                    Share of views per platform
                  </div>
                  {pieSegs.length ? (
                    <div className="donutwrap">
                      <svg width="150" height="150" viewBox="0 0 130 130">
                        <g transform="rotate(-90 65 65)" fill="none" strokeWidth="17">
                          <circle cx="65" cy="65" r="54" stroke="rgba(255,255,255,.06)" />
                          {pieSegs.map((s) => (
                            <circle
                              key={s.platform}
                              cx="65"
                              cy="65"
                              r="54"
                              stroke={color(s.platform)}
                              strokeDasharray={`${s.dash} ${C - s.dash}`}
                              strokeDashoffset={s.offset}
                            />
                          ))}
                        </g>
                        <text
                          x="65"
                          y="61"
                          textAnchor="middle"
                          fill="currentColor"
                          fontSize="19"
                          fontWeight="700"
                          fontFamily="sans-serif"
                        >
                          {fmt(pieTotal)}
                        </text>
                        <text
                          x="65"
                          y="78"
                          textAnchor="middle"
                          fill="rgba(128,128,160,.8)"
                          fontSize="10"
                          fontFamily="sans-serif"
                        >
                          views
                        </text>
                      </svg>
                      <div className="dleg" style={{ width: "100%" }}>
                        {pieSegs.map((s) => (
                          <div className="row" key={s.platform}>
                            <span className="d" style={{ background: color(s.platform) }} />{" "}
                            {PLATFORM_LABELS[s.platform as Platform] ?? s.platform}{" "}
                            <b>{Math.round(s.frac * 100)}%</b>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="empty" style={{ padding: "14px 8px" }}>
                      <b>Appears with view data</b>
                      <p>{loading ? "Loading…" : "The breakdown renders once posts report views."}</p>
                    </div>
                  )}
                </div>

                <div id="an-followers" className="card glass">
                  <h3>Recent followers</h3>
                  <div className="sub">All platforms except YouTube · 30-day change</div>
                  <GainRows accounts={otherAccounts} label="Follower gains" />
                </div>

                <div id="an-subs" className="card glass">
                  <h3>Recent subscribers</h3>
                  <div className="sub">YouTube · 30-day change</div>
                  <GainRows accounts={ytAccounts} label="Subscriber gains" />
                </div>
              </div>

              {/* center column */}
              <div className="ancol mid">
                <div id="an-engagement" className="card glass anuploads">
                  <div className="rowhead">
                    <div>
                      <h3>Engagement</h3>
                      <div className="sub">
                        What people did beyond watching, over {rangeLabel === "all time" ? "all time" : `the last ${rangeLabel}`}
                      </div>
                    </div>
                  </div>
                  <div className="ucounts">
                    {engagement.map((e) => (
                      <div className="ucount" key={e.label}>
                        <div className="n">{loading ? "…" : e.value}</div>
                        <div className="l">{e.label}</div>
                      </div>
                    ))}
                    {followsReported && (
                      <div className="ucount">
                        <div className="n">{loading ? "…" : fmt(totalFollows)}</div>
                        <div className="l">Followed</div>
                      </div>
                    )}
                    {dmsReported && (
                      <div className="ucount" title={`across ${campaigned.length} video${campaigned.length === 1 ? "" : "s"} running a campaign`}>
                        <div className="n">{loading ? "…" : fmt(totalDms)}</div>
                        <div className="l">DMs sent</div>
                      </div>
                    )}
                    {dmsReported && anyDmClicks && (
                      <div className="ucount">
                        <div className="n">{loading ? "…" : fmt(totalDmClicks)}</div>
                        <div className="l">Link opens</div>
                      </div>
                    )}
                  </div>
                  {!followsReported && !loading && (
                    <p className="lnote" style={{ marginLeft: 0, marginTop: 10 }}>
                      Followers gained per video is not being reported yet. The field arrives empty
                      on every post of every platform, so showing a zero here would read as a result
                      rather than a gap.
                    </p>
                  )}
                  {totalSaves === null && !loading && (
                    <p className="lnote" style={{ marginLeft: 0, marginTop: 6 }}>
                      Saves are counted on Instagram only. YouTube and Facebook have no save
                      button, and TikTok has one but has never reported the number, so counting
                      its zeros would understate a real total rather than leave it out.
                    </p>
                  )}
                </div>

                <div id="an-uploaded" className="card glass anuploads">
                  <div className="rowhead">
                    <div>
                      <h3>Videos uploaded</h3>
                      <div className="sub">Across every connected platform</div>
                    </div>
                  </div>
                  <div className="ucounts">
                    {uploadCounts.map((u) => (
                      <div className="ucount" key={u.days}>
                        <div className="n">{loading ? "…" : u.count}</div>
                        <div className="l">last {u.days} days</div>
                      </div>
                    ))}
                  </div>
                </div>

                <div id="an-pervideo" className="card glass">
                  <div className="rowhead">
                    <div>
                      <h3>Views per video</h3>
                      <div className="sub">Last {barPosts.length || "-"} videos, colored by platform</div>
                    </div>
                  </div>
                  {barPosts.length ? (
                    <div className="bars" style={{ height: 190, marginTop: 10 }}>
                      {barPosts.map((p) => (
                        <div className="bar" key={p.id} title={p.title}>
                          <div className="bv">{fmt(p.views)}</div>
                          <div
                            className="fill"
                            style={{
                              height: `${Math.max(3, (p.views / maxBar) * 100)}%`,
                              background: `linear-gradient(180deg,${color(p.platforms[0] ?? "")},#3f6fd0)`,
                            }}
                          />
                          <div className="bl">
                            {new Date(p.publishedAt).toLocaleDateString([], {
                              month: "numeric",
                              day: "numeric",
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty" style={{ padding: "14px 8px" }}>
                      <b>{loading ? "Loading…" : "No videos yet"}</b>
                      <p>Bars render from the provider's post analytics.</p>
                    </div>
                  )}
                </div>

                <div id="an-views" className="card glass">
                  <div className="rowhead">
                    <div>
                      <h3>Views over time</h3>
                      <div className="sub">
                        By publish date{tab === "all" ? ", per platform and combined" : ""}
                      </div>
                    </div>
                  </div>
                  <ViewsChart posts={all} platforms={activePlatforms} />
                </div>

                <div id="an-videos" className="card glass">
                  <div className="rowhead">
                    <div>
                      <h3>Last 10 uploads</h3>
                      <div className="sub">
                        {tab === "all"
                          ? "Most recent videos across every platform"
                          : `Most recent ${activeTab?.label ?? tab} videos`}
                      </div>
                    </div>
                  </div>
                  {last10.length ? (
                    <div className="antable">
                      <div className="hd">
                        <span />
                        <span>Video</span>
                        <span style={{ textAlign: "right" }}>Views</span>
                        <span style={{ textAlign: "right" }}>Saves</span>
                        <span style={{ textAlign: "right" }}>Comments</span>
                        <span style={{ textAlign: "right" }}>Shares</span>
                        <span style={{ textAlign: "right" }}>Avg view</span>
                        <span style={{ textAlign: "right" }}>Length</span>
                      </div>
                      {last10.map((p) => (
                        <div className="arow" key={p.id}>
                          <div className="anthumb">
                            {thumb(p.thumbnailUrl) && <img src={thumb(p.thumbnailUrl)!} alt="" />}
                          </div>
                          <div className="t">
                            <b title={p.title}>{p.title}</b>
                            <span>
                              {fmtDate(p.publishedAt)}
                              {" · "}
                              {p.platforms.map((pl) => PLATFORM_LABELS[pl] ?? pl).join(", ")}
                            </span>
                          </div>
                          <div className="m">{fmt(p.views)}</div>
                          {/* A dash, not a zero, where the platform has no save
                              button: nobody saved it is a different fact from
                              nobody could. */}
                          <div className="m">
                            {reportsSaves(p.platforms) ? fmt(p.saves) : "-"}
                          </div>
                          <div className="m">{fmt(p.comments)}</div>
                          <div className="m">{fmt(p.shares)}</div>
                          <div className="m">{p.avgWatchSec != null ? fmtDur(p.avgWatchSec) : "-"}</div>
                          <div className="m">{fmtDur(p.durationSec)}</div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty" style={{ padding: "14px 8px" }}>
                      <b>{loading ? "Loading…" : "No uploads found"}</b>
                      <p>Connected accounts' videos appear here automatically.</p>
                    </div>
                  )}
                </div>

              </div>

              {/* right column */}
              <div className="ancol">
                <div id="an-most" className="card glass">
                  <h3>Most viewed</h3>
                  <div className="sub">Top videos across all platforms</div>
                  {mostViewed.length ? (
                    <div className="anmost">
                      {mostViewed.map((p) => (
                        <div className="arow" key={p.id}>
                          <div className="anthumb" style={{ width: 38, height: 48 }}>
                            {thumb(p.thumbnailUrl) && <img src={thumb(p.thumbnailUrl)!} alt="" />}
                          </div>
                          <div className="t">
                            <b title={p.title}>{p.title}</b>
                            <span>{PLATFORM_LABELS[p.platforms[0] ?? "instagram"] ?? ""}</span>
                          </div>
                          <span className="v">{fmt(p.views)}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty" style={{ padding: "14px 8px" }}>
                      <b>{loading ? "Loading…" : "Appears with view data"}</b>
                      <p>Ranks build from every connected platform.</p>
                    </div>
                  )}
                </div>

                <div id="an-growth" className="card glass">
                  <h3>Followers over time</h3>
                  <div className="sub">Latest snapshot per account</div>
                  <GainRows accounts={accounts} label="Follower counts" />
                </div>
              </div>
            </div>

            <h3 className="gx-section" id="an-sorter">Views divider</h3>
            <div className="anranks">
              <RankCard
                title="1M+ club"
                range="Top 10 videos with 1,000,000+ views"
                tier={tier1m}
                rangeLabel="30d"
              />
              <RankCard
                title="100K to 999K"
                range="Top 10 videos with 100,000 to 999,999 views"
                tier={tier100k}
                rangeLabel="30d"
              />
              <RankCard
                title="10K to 99K"
                range="Top 10 videos with 10,000 to 99,999 views"
                tier={tier10k}
                rangeLabel="30d"
              />
            </div>

            {/* L3 (Torerone only): the lead funnel per landing page video. */}
            {selectedClient && isOwnBrand(selectedClient.name) && <LeadFunnel clientId={selectedClient.id} posts={posts} />}

            <QueueCard posts={queue} loading={queueLoading} />

                <div id="an-carousels" className="card glass">
              <div className="rowhead">
                <div>
                  <h3>Carousels</h3>
                  <div className="sub">
                    Slide posts and how they did. Shares include TikTok reposts.
                  </div>
                </div>
              </div>
              {carousels.length ? (
                <div className="anmost" style={{ marginTop: 8 }}>
                  {carousels.map((p) => (
                    <div className="arow" key={p.id}>
                      <div className="anthumb" style={{ width: 38, height: 48 }}>
                        {thumb(p.thumbnailUrl) && <img src={thumb(p.thumbnailUrl)!} alt="" />}
                      </div>
                      <div className="t">
                        <b title={p.title}>{p.title}</b>
                        <span>
                          {fmtDate(p.publishedAt)}
                          {" · "}
                          {p.platforms.map((pl) => PLATFORM_LABELS[pl] ?? pl).join(", ")}
                          {" · "}
                          {fmt(p.likes)} likes · {fmt(p.comments)} comments ·{" "}
                          {fmt(p.shares)} shares · {fmt(p.saves)} saves
                        </span>
                      </div>
                      <span className="v">{fmt(p.views)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="empty" style={{ padding: "14px 8px" }}>
                  <b>{loading ? "Loading…" : "No carousels yet"}</b>
                  <p>
                    Add one in Upload and Schedule and it appears here with its views, likes,
                    comments, shares and saves. Carousels posted straight on the platform
                    count too.
                  </p>
                </div>
              )}
            </div>
            </div>

            <div className="note">
              Views, rankings, and uploads pull live from every platform connected under{" "}
              {selectedClient.name}; new platforms join automatically once connected. Watch time
              counts only the platforms that report it. Export builds a branded PDF report.
            </div>

            <DataProvenance
              platforms={connectedPlatforms.map((a) => a.platform)}
              refreshedAt={lastRefreshedAt}
            />
          </>
        )}
      </div>
    </section>
  );
}
