/**
 * Turns real analytics into the JSON the Torerone report template renders.
 *
 * Three honesty rules run through this file:
 *  - A change indicator is only emitted when a genuine prior period exists.
 *    Follower and subscriber counts are point-in-time snapshots that only
 *    began on 2026-07-25, so they are shown without an arrow rather than
 *    compared against nothing.
 *  - Watch time is derived from views multiplied by average watch, because
 *    YouTube's Data API does not report it. Every label says "estimated".
 *  - A metric is only shown for platforms that actually report it. Saves
 *    ask reportsSaves() rather than summing whatever arrived, so a period
 *    with nothing save-reporting in it leaves the row out instead of
 *    printing a zero the client would read as their result.
 */

import {
  isOwnBrand,
  funnelRate,
  metricFootnotes,
  topVideoByLeads,
  type LeadEvent,
  type VisitDay,
  buildProvenance,
  reportsSaves,
  reportsMetric,
  reportsMetricOn,
  seriesSummary,
  sumReported,
  ZERO_IS_UNMEASURED,
  type MetricName,
  type DayPoint,
  type Provenance,
} from "@toreroflow/core";

export type Direction = "up" | "down" | "flat";

export interface Delta {
  dir: Direction;
  label: string;
}

export interface ReportPost {
  /** video | image | carousel. Carousels get their own card on the report. */
  mediaType?: string;
  title: string;
  publishedAt: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  /**
   * Instagram only in practice. YouTube and Facebook have no save button, and
   * TikTok has one the provider has never reported. Ask reportsSaves() rather
   * than trusting this to be a measurement.
   */
  saves: number;
  reach: number;
  avgWatchSec: number | null;
  /** Length of the video itself, which turns average watch into a percentage. */
  durationSec: number | null;
  platforms: string[];
  /** "platform:platformPostId", which is how a card finds its captured series. */
  platformKey?: string | null;
  /*
   * There are deliberately no post-level impressions, clicks or totalWatchSec
   * fields here. Those are the aggregates the report used to read, and reading
   * them is the bug this phase removed: a post total folds in the platforms a
   * metric is suppressed for, which for impressions meant printing Instagram's
   * views under a second heading. Every one of them is now totalled from
   * byPlatform below, so the wrong number is not merely unused, it is absent.
   */
  /** When the provider last refreshed these figures, ISO, or null. */
  metricsUpdatedAt?: string | null;
  byPlatform: Array<{
    platform: string;
    views: number;
    accountId?: string;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    saves: number | null;
    reach: number | null;
    impressions: number | null;
    clicks: number | null;
    avgWatchSec: number | null;
    totalWatchSec: number | null;
    /** Followers gained from this post on this platform. */
    follows?: number | null;
    /** DMs a comment-to-DM campaign sent for this post, and link opens. */
    dms?: number | null;
    dmClicks?: number | null;
    /**
     * MetricNames this row's own platform API supplied, so a directly
     * connected channel reports what its platform does not report in general.
     * Absent on broker rows, which is what keeps an unconnected channel's
     * missing metrics absent rather than zero.
     */
    directMetrics?: string[];
  }>;
  /** Public link to the video, so the report can point at the real thing. */
  url?: string | null;
  /** Thumbnail URL; inlined as a data URI before publishing. */
  thumbnailUrl?: string | null;
}

export interface ReportAccount {
  /** SocialAccount id, which is what tells two pages on one platform apart. */
  id?: string;
  platform: string;
  handle: string;
  displayName: string | null;
  followers: number | null;
}

const BRAND: Record<string, string> = {
  instagram: "ig",
  youtube: "yt",
  tiktok: "tiktok",
  facebook: "fb",
  snapchat: "snap",
  linkedin: "li",
};

const PLATFORM_NAME: Record<string, string> = {
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok",
  facebook: "Facebook",
  snapchat: "Snapchat",
  linkedin: "LinkedIn",
};

/** Compact display number: 4.82M, 611.4K, 6,410. */
export function fmt(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 100_000) return `${(n / 1_000).toFixed(1)}K`;
  if (Math.abs(n) >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return Math.round(n).toLocaleString("en-US");
}

/** Seconds to m:ss, for average view duration. */
export function fmtDur(sec: number | null): string {
  if (sec == null || sec <= 0) return "-";
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Hours, rounded for display. */
function fmtHours(sec: number): string {
  return fmt(Math.round(sec / 3600));
}

/**
 * Percentage change, or null when there is nothing meaningful to compare.
 * A previous value of zero would make any change infinite, so it yields no
 * indicator rather than a misleading one.
 */
export function delta(current: number, previous: number): Delta | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  if (previous <= 0) return null;
  const pct = ((current - previous) / previous) * 100;
  const rounded = Math.round(Math.abs(pct));
  if (rounded === 0) return { dir: "flat", label: "0%" };
  return { dir: pct > 0 ? "up" : "down", label: `${rounded}%` };
}

const inRange = (iso: string, from: Date, to: Date): boolean => {
  const t = new Date(iso).getTime();
  return t >= from.getTime() && t <= to.getTime();
};

const sum = (rows: ReportPost[], pick: (p: ReportPost) => number): number =>
  rows.reduce((acc, p) => acc + (pick(p) || 0), 0);

const engagementOf = (rows: ReportPost[]): number =>
  sum(rows, (p) => p.likes + p.comments + p.shares);

/** views x average watch, in seconds. Only counts posts reporting a watch time. */
function estimatedWatchSec(rows: ReportPost[], fallbackAvg: number | null): number {
  return rows.reduce((acc, p) => {
    const avg = p.avgWatchSec ?? fallbackAvg;
    return acc + (avg && avg > 0 ? p.views * avg : 0);
  }, 0);
}

function monthLabel(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short" });
}

/**
 * When the figures on this page were last pulled from the platforms, in plain
 * words, or null when no post in the period carries a timestamp.
 *
 * The most recent refresh across the period, because that is the question a
 * client is actually asking: how old is what I am looking at.
 */
export function lastRefreshed(rows: readonly ReportPost[]): string | null {
  const times = rows
    .map((p) => (p.metricsUpdatedAt ? new Date(p.metricsUpdatedAt).getTime() : NaN))
    .filter((t) => !Number.isNaN(t));
  if (!times.length) return null;
  const d = new Date(Math.max(...times));
  return `Figures last refreshed ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
}

export interface BuildReportInput {
  clientName: string;
  /**
   * Who prepared this, on paper.
   *
   * The registered company where there is one, so the document a client keeps
   * names the entity they are actually paying, and the brand otherwise.
   */
  businessName: string;
  accounts: ReportAccount[];
  /** Every post available, any period; this function does the windowing. */
  posts: ReportPost[];
  periodStart: Date;
  periodEnd: Date;
  /** Action items for the plan section; falls back to derived ones. */
  planItems?: string[];
  generatedAt?: Date;
  /**
   * Captured daily history, keyed "platform:platformPostId". Loaded by the
   * caller with loadSeries so this function stays synchronous and pure.
   * Absent means no series, which every card handles by drawing nothing.
   */
  series?: Map<string, DayPoint[]>;
  /**
   * L3 (Torerone only): the brand's landing pages, their leads and visits,
   * for the top video by leads that leads the summary. Ignored for any other
   * brand, whose report stays exactly as it was.
   */
  leads?: {
    pages: Array<{ id: string; slug: string; title: string; thumbUrl: string | null }>;
    leads: LeadEvent[];
    visits: VisitDay[];
  };
}

/**
 * The summary's lead card (L3, item 24): the period's top video by leads,
 * its conversion and where the leads came from, or the empty state.
 */
export function topLeadCard(input: NonNullable<BuildReportInput["leads"]>, from: Date, to: Date): Record<string, unknown> {
  const top = topVideoByLeads(input.pages, input.leads, input.visits, from, to);
  const eyebrow = "Top video by leads";
  if (!top) {
    return { eyebrow, empty: "No landing page leads came in this period. The video that brings the most will lead this summary." };
  }
  const total = top.leads;
  return {
    eyebrow,
    title: top.title,
    ...(top.thumbUrl ? { thumb: top.thumbUrl } : {}),
    leads: fmt(top.leads),
    leadsLabel: top.leads === 1 ? "lead" : "leads",
    rate: funnelRate(top.rate),
    rateLabel: top.rate === null ? "no landing page visits counted" : `of ${fmt(top.visits)} landing page visit${top.visits === 1 ? "" : "s"}`,
    sources: top.sources.map((s) => ({ label: s.label, value: fmt(s.leads), pct: Math.round((s.leads / total) * 100) })),
  };
}

export function buildReportData(input: BuildReportInput): Record<string, unknown> {
  const { clientName, businessName, periodStart, periodEnd } = input;
  /*
   * LinkedIn (J2) is Torerone's alone. Its account only ever exists on
   * Torerone, and this keeps it that way on paper: any other brand's report
   * drops a LinkedIn account and every LinkedIn number before anything is summed.
   */
  const own = isOwnBrand(clientName);
  const accounts = own ? input.accounts : input.accounts.filter((a) => a.platform !== "linkedin");
  const posts = own
    ? input.posts
    : input.posts
        .filter((p) => !(p.platforms.length > 0 && p.platforms.every((pl) => pl === "linkedin")))
        .map((p) => (p.platforms.includes("linkedin") ? { ...p, platforms: p.platforms.filter((pl) => pl !== "linkedin"), byPlatform: p.byPlatform.filter((x) => x.platform !== "linkedin") } : p));
  const generatedAt = input.generatedAt ?? new Date();
  const series = input.series ?? new Map<string, DayPoint[]>();

  const periodMs = periodEnd.getTime() - periodStart.getTime();
  const prevStart = new Date(periodStart.getTime() - periodMs - 1);
  const prevEnd = new Date(periodStart.getTime() - 1);

  const current = posts.filter((p) => inRange(p.publishedAt, periodStart, periodEnd));
  const previous = posts.filter((p) => inRange(p.publishedAt, prevStart, prevEnd));
  const carousels = current.filter((p) => p.mediaType === "carousel");
  const prevCarousels = previous.filter((p) => p.mediaType === "carousel");

  const watches = current.map((p) => p.avgWatchSec).filter((x): x is number => x != null && x > 0);
  const avgWatch = watches.length ? watches.reduce((a, b) => a + b, 0) / watches.length : null;
  const prevWatches = previous
    .map((p) => p.avgWatchSec)
    .filter((x): x is number => x != null && x > 0);
  const prevAvgWatch = prevWatches.length
    ? prevWatches.reduce((a, b) => a + b, 0) / prevWatches.length
    : null;

  const views = sum(current, (p) => p.views);
  const prevViews = sum(previous, (p) => p.views);
  const engagement = engagementOf(current);
  const prevEngagement = engagementOf(previous);
  const watchSec = estimatedWatchSec(current, avgWatch);
  const prevWatchSec = estimatedWatchSec(previous, prevAvgWatch);

  const ytAccounts = accounts.filter((a) => a.platform === "youtube");
  const otherAccounts = accounts.filter((a) => a.platform !== "youtube");
  const subscribers = ytAccounts.reduce((s, a) => s + (a.followers ?? 0), 0);
  const followers = otherAccounts.reduce((s, a) => s + (a.followers ?? 0), 0);

  const periodLabel = `${periodStart.toLocaleDateString("en-US", { month: "long", day: "numeric" })} - ${periodEnd.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}`;

  /* ---- headline KPIs. Only real comparisons get an arrow. ---- */
  const kpis: Array<Record<string, unknown>> = [
    {
      label: "Total Views",
      value: fmt(views),
      hot: true,
      note: "vs last month",
      ...(delta(views, prevViews) ? { delta: delta(views, prevViews) } : {}),
    },
    {
      label: "Total Engagement",
      value: fmt(engagement),
      note: "likes, comments, shares",
      ...(delta(engagement, prevEngagement)
        ? { delta: delta(engagement, prevEngagement) }
        : {}),
    },
    {
      label: "Videos Published",
      value: fmt(current.length),
      note: "this period",
      ...(delta(current.length, previous.length)
        ? { delta: delta(current.length, previous.length) }
        : {}),
    },
    {
      label: "Watch Time (hrs)",
      value: watchSec > 0 ? fmtHours(watchSec) : "-",
      note: "estimated from views",
      ...(watchSec > 0 && delta(watchSec, prevWatchSec)
        ? { delta: delta(watchSec, prevWatchSec) }
        : {}),
    },
    // No delta on the two below: follower history does not reach back a month
    // yet, so a comparison would be invented.
    ...(otherAccounts.length
      ? [{ label: "Followers", value: fmt(followers), note: "current total" }]
      : []),
    ...(ytAccounts.length
      ? [{ label: "Subscribers", value: fmt(subscribers), note: "current total" }]
      : []),
    /*
     * Carousels get their own card only when the period has any. They are a
     * different kind of work from video (designed slides, not shot footage),
     * so a client paying for both should see both counted; a client with
     * none should not see a zero implying work that was never promised.
     */
    ...(carousels.length
      ? [
          {
            label: "Carousels",
            value: fmt(carousels.length),
            note: `${fmt(sum(carousels, (p) => p.views))} views · ${fmt(sum(carousels, (p) => p.likes + p.comments + p.shares + p.saves))} interactions`,
            ...(delta(carousels.length, prevCarousels.length)
              ? { delta: delta(carousels.length, prevCarousels.length) }
              : {}),
          },
        ]
      : []),
  ];

  /* ---- per-account sections ----
     One card per connected account, not per platform. With one Facebook the
     two are the same thing; with two, a per-platform card would put the first
     page's handle over both pages' numbers, which is a lie with a byline.
     Posts that never learned their account only count toward a platform with
     a single account, where attribution is not in question. */
  const platforms = accounts.map((account) => {
    const platform = account.platform;
    const multi = accounts.filter((x) => x.platform === platform).length > 1;
    const mine = (b: { platform: string; views: number; accountId?: string }) =>
      b.platform === platform && (!multi || b.accountId === account.id);
    const scoped = current
      .filter((p) => p.byPlatform.some(mine))
      .map((p) => ({
        ...p,
        views: p.byPlatform.find(mine)?.views ?? 0,
      }));
    const prevScoped = previous
      .filter((p) => p.byPlatform.some(mine))
      .map((p) => ({
        ...p,
        views: p.byPlatform.find(mine)?.views ?? 0,
      }));

    const pViews = sum(scoped, (p) => p.views);
    const pPrevViews = sum(prevScoped, (p) => p.views);
    const pLikes = sum(scoped, (p) => p.likes);
    const pComments = sum(scoped, (p) => p.comments);
    const pShares = sum(scoped, (p) => p.shares);
    const pWatches = scoped
      .map((p) => p.avgWatchSec)
      .filter((x): x is number => x != null && x > 0);
    const pAvgWatch = pWatches.length
      ? pWatches.reduce((a, b) => a + b, 0) / pWatches.length
      : null;
    const engRate = pViews > 0 ? ((pLikes + pComments) / pViews) * 100 : null;
    const top = [...scoped].sort((a, b) => b.views - a.views)[0];

    const metrics: Array<Record<string, unknown>> = [
      { l: "Views", v: fmt(pViews), ...(delta(pViews, pPrevViews) ? { d: delta(pViews, pPrevViews) } : {}) },
      { l: "Likes", v: fmt(pLikes) },
      { l: "Comments", v: fmt(pComments) },
      { l: "Shares", v: fmt(pShares) },
      { l: "Videos", v: fmt(scoped.length) },
      { l: "Engagement", v: engRate != null ? `${engRate.toFixed(1)}%` : "-" },
      { l: "Avg View", v: fmtDur(pAvgWatch) },
      {
        l: platform === "youtube" ? "Subscribers" : "Followers",
        v: fmt(account.followers ?? 0),
      },
    ];

    return {
      brand: BRAND[platform] ?? platform,
      name: PLATFORM_NAME[platform] ?? platform,
      handle: `@${account.handle}`,
      headline: { value: fmt(pViews), label: "Views" },
      metrics,
      ...(top
        ? {
            topPost: {
              tag: "Top Video",
              title: top.title,
              stats: `${fmt(top.views)} views`,
              ...(top.url ? { url: top.url } : {}),
              ...(top.thumbnailUrl ? { thumb: top.thumbnailUrl } : {}),
            },
          }
        : {}),
      share: {
        pct: views > 0 ? Math.round((pViews / views) * 100) : 0,
        label: views > 0 ? `${Math.round((pViews / views) * 100)}% of period views` : "no views yet",
      },
    };
  });

  /* ---- three months of trend, as requested ---- */
  const monthBars: Array<{ cap: string; val: string; pct: number }> = [];
  const monthTotals: number[] = [];
  for (let back = 2; back >= 0; back--) {
    const mStart = new Date(periodStart.getFullYear(), periodStart.getMonth() - back, 1);
    const mEnd = new Date(periodStart.getFullYear(), periodStart.getMonth() - back + 1, 0, 23, 59, 59);
    const mViews = sum(
      posts.filter((p) => inRange(p.publishedAt, mStart, mEnd)),
      (p) => p.views,
    );
    monthTotals.push(mViews);
    monthBars.push({ cap: monthLabel(mStart), val: fmt(mViews), pct: 0 });
  }
  const maxMonth = Math.max(1, ...monthTotals);
  monthBars.forEach((b, i) => {
    b.pct = Math.round((monthTotals[i]! / maxMonth) * 100);
  });

  /*
   * Saves are counted on Instagram only. YouTube and Facebook have no save
   * button, and TikTok has one but has never reported the number, so its posts
   * would only contribute zeros. A client seeing "Saves 0" beside real likes
   * would read it as a bad month rather than a metric their platform does not
   * keep, so the row appears only when a save-reporting platform is in the
   * period.
   *
   * The same rule the analytics screen applies, from the same place, so this
   * document cannot quietly disagree with the screen it was generated from.
   * See SAVES_REPORTED_BY in packages/core for the measurement behind it.
   */
  const savable = current.filter((p) => reportsSaves(p.platforms));
  const refreshed = lastRefreshed(current);
  const engRows = [
    { name: "Likes", value: sum(current, (p) => p.likes), color: "linear-gradient(90deg,#FF8A78,#E5473C)" },
    { name: "Comments", value: sum(current, (p) => p.comments), color: "linear-gradient(90deg,#8b7bff,#4ea8ff)" },
    { name: "Shares", value: sum(current, (p) => p.shares), color: "linear-gradient(90deg,#25f4ee,#1c9c98)" },
    ...(savable.length
      ? [
          {
            name: "Saves",
            value: sum(savable, (p) => p.saves),
            color: "linear-gradient(90deg,#57d6a0,#2f9c73)",
          },
        ]
      : []),
  ];
  const maxEng = Math.max(1, ...engRows.map((r) => r.value));

  /* ---- top content across every platform ---- */
  const topContent = [...current]
    .sort((a, b) => b.views - a.views)
    .slice(0, 6)
    .map((p) => {
      const platform = p.platforms[0] ?? "instagram";
      const rate = p.views > 0 ? ((p.likes + p.comments) / p.views) * 100 : 0;
      return {
        brand: BRAND[platform] ?? platform,
        tag: PLATFORM_NAME[platform] ?? platform,
        title: p.title,
        value: fmt(p.views),
        note: rate > 0 ? `${rate.toFixed(1)}% eng` : "",
        // Makes the card a link straight to the video on its platform.
        ...(p.url ? { url: p.url } : {}),
        ...(p.thumbnailUrl ? { thumb: p.thumbnailUrl } : {}),
      };
    });

  /* ---- highlight line ---- */
  const viewsDelta = delta(views, prevViews);
  const best = [...current].sort((a, b) => b.views - a.views)[0];
  const highlightBig = viewsDelta ? `${viewsDelta.dir === "down" ? "-" : "+"}${viewsDelta.label}` : fmt(views);
  const highlightHtml = best
    ? `<b>${fmt(views)} views</b> across ${current.length} video${current.length === 1 ? "" : "s"} this period. The strongest performer pulled <b>${fmt(best.views)} views</b> on its own.`
    : `No videos were published in this period.`;

  const planItems =
    input.planItems && input.planItems.length
      ? input.planItems
      : derivePlanItems(current, platforms, avgWatch);

  return {
    report: {
      tag: "Monthly Performance Report",
      eyebrow: "Proven Results",
      titleTop: "The Numbers",
      titleAccent: "Speak.",
      intro: `A full breakdown of the views, engagement, and growth generated for ${clientName} this period across every platform we run.`,
    },
    meta: [
      { k: "Client", v: clientName },
      { k: "Reporting Period", v: periodLabel },
      { k: "Prepared By", v: businessName },
      {
        k: "Platforms",
        v: `${accounts.length} account${accounts.length === 1 ? "" : "s"} managed`,
      },
    ],
    headline: { eyebrow: "At a glance", title: "Performance Summary", kpis },
    // L3 (Torerone only): the summary leads with the top video by leads.
    ...(own ? { topLead: topLeadCard(input.leads ?? { pages: [], leads: [], visits: [] }, periodStart, periodEnd) } : {}),
    highlight: { big: highlightBig, html: highlightHtml },
    platformsSection: { eyebrow: "Channel by channel", title: "Platform Breakdown" },
    platforms,
    trends: {
      eyebrow: "Direction of travel",
      title: "Trends",
      weekly: {
        title: "Views by month",
        sub: "Last 3 months",
        bars: monthBars,
      },
      engagement: {
        title: "Engagement mix",
        sub: "This period",
        bars: engRows.map((r) => ({
          name: r.name,
          value: fmt(r.value),
          pct: Math.round((r.value / maxEng) * 100),
          color: r.color,
        })),
      },
    },
    topContent: { eyebrow: "What worked", title: "Top Content", items: topContent },
    videos: buildVideos(current, series, periodStart.toISOString(), periodEnd.toISOString()),
    videosSection: { eyebrow: "Every upload", title: "Video Breakdown" },
    plan: { eyebrow: "Next", title: "The Plan", items: planItems },
    footer: {
      contactHtml: `<b>${businessName}</b><br>hello@example.com · torerone.com<br>Report generated ${generatedAt.toLocaleDateString("en-US", { month: "long", year: "numeric" })}`,
      note: "Short form content that performs",
      // Omitted entirely when nothing in the period carries a timestamp: a
      // line saying when the numbers were refreshed has to be true or absent.
      ...(refreshed ? { refreshed } : {}),
    },
    /*
     * Where these numbers came from, what nobody publishes, and the links
     * YouTube's terms require wherever its data is shown.
     *
     * Built from the same core module the app's own screens read, so a client
     * comparing the page they were sent against the screen the operator is
     * looking at cannot be told two different things. The date is the newest
     * refresh across the period, or absent, on the same rule as the line above.
     */
    provenance: buildProvenance(
      accounts.map((a) => a.platform),
      newestRefresh(current),
    ),
    // L3 (Torerone only): what a view or a reach means on each platform shown.
    ...(own ? footnotesFor([...accounts.map((a) => a.platform), ...current.flatMap((p) => p.platforms)]) : {}),
  };
}

/** The report's platform footnotes block, or nothing when no platform has one. */
function footnotesFor(platforms: string[]): { footnotes?: { title: string; items: Array<{ label: string; text: string }> } } {
  const items = metricFootnotes(platforms).map((f) => ({ label: f.label, text: f.text }));
  return items.length ? { footnotes: { title: "How each platform counts", items } } : {};
}

/** The most recent moment any post in the period was refreshed, or null. */
function newestRefresh(rows: readonly ReportPost[]): Date | null {
  const times = rows
    .map((p) => (p.metricsUpdatedAt ? new Date(p.metricsUpdatedAt).getTime() : NaN))
    .filter((t) => !Number.isNaN(t));
  return times.length ? new Date(Math.max(...times)) : null;
}

/**
 * One card per video for the report's Video breakdown tab.
 *
 * Everything here is either measured or absent. A metric the card's platforms
 * do not report is null and renders as nothing at all: not a zero, and no
 * longer a sentence explaining the absence. The explanations were on every
 * card of every report and taught a client nothing.
 *
 * "Retention" is average watch over the video's length, which is the only
 * retention any platform we can reach reports. There is no per-second curve to
 * draw, so none is drawn.
 */
export interface ReportVideo {
  title: string;
  date: string;
  platforms: string[];
  thumb: string | null;
  url: string | null;
  views: string;
  likes: string;
  comments: string;
  /** Shares and reposts as the platforms report them: one number. */
  shares: string;
  /** Null when no platform on this post has a save button that reports. */
  saves: string | null;
  /** Null when no platform on this post reports it. */
  reach: string | null;
  impressions: string | null;
  clicks: string | null;
  /** Total time watched across all viewers, e.g. "27m 32s". */
  totalWatch: string | null;
  /**
   * Followers gained from this video, or null when nothing measured it.
   *
   * Null on almost everything, and that is correct rather than a gap: no
   * platform reports this through the broker, so it appears only on a channel
   * connected directly to its own API. Today that is YouTube's
   * subscribersGained. Instagram documents follows for feed posts and stories
   * but not for Reels, and TikTok does not offer it at all.
   */
  follows: string | null;
  /**
   * DMs this video's comment-to-DM campaign sent, or null when it had none.
   *
   * Null on every video without a campaign, which is the honest answer: a DM
   * is not something a platform measures per post, so the number exists only
   * where we set one up to exist. A zero here means the campaign ran and
   * nobody commented the keyword, which is a result and prints as one.
   */
  dms: string | null;
  /** Link opens among those DMs. Null when the campaign tracked no link. */
  dmClicks: string | null;
  /** Engagement as a percentage of views, e.g. "4.2%". Null below 1 view. */
  engagement: string | null;
  /** 0-100, average watch over length. Null when either side is unreported. */
  watchPct: number | null;
  avgWatch: string;
  /** Views gained across the report window. Null with under two captured days. */
  viewsAdded: string | null;
  /** "this period" or "since we started tracking", per seriesSummary. */
  viewsAddedLabel: string;
  /** Raw view counts for the inline sparkline. Empty when there is no series. */
  spark: number[];
  /** One row per platform, for a video that went to more than one. */
  byPlatform: Array<{ platform: string; stats: Array<{ label: string; value: string }> }>;
  tips: string[];
}

/** Median of a list, 0 when empty. The middle video, not the average, so one
 *  runaway hit does not make every other video read as a failure. */
function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** Plain-words coaching per video, from its numbers against the period's. */
function videoTips(p: ReportPost, medViews: number, avgEng: number): string[] {
  const tips: string[] = [];
  const eng = p.views > 0 ? ((p.likes + p.comments + p.shares) / p.views) * 100 : null;
  const watchPct =
    p.avgWatchSec && p.durationSec && p.durationSec > 0
      ? Math.min(100, Math.round((p.avgWatchSec / p.durationSec) * 100))
      : null;

  if (medViews > 0 && p.views >= medViews * 2) {
    tips.push(
      `This one pulled ${(p.views / medViews).toFixed(1)}x your typical video this period. Whatever the format was, make it again before the moment passes.`,
    );
  } else if (medViews > 0 && p.views < medViews / 2) {
    tips.push(
      "This ran well under your usual reach. That is almost always the first three seconds: open on the payoff, not the setup.",
    );
  }

  if (watchPct != null) {
    if (watchPct >= 60) {
      tips.push(
        `Viewers stayed for ${watchPct}% of it on average, which is a strong hold. A longer cut of this idea would likely keep them too.`,
      );
    } else if (watchPct < 30) {
      tips.push(
        `The average viewer left before a third of the way in. Front-load the best moment and cut anything that waits to get going.`,
      );
    }
  }

  if (eng != null && avgEng > 0) {
    if (eng >= avgEng * 1.5) {
      tips.push(
        "People interacted with this one well above your average. Pin a comment asking a question and it will climb further.",
      );
    } else if (eng < avgEng / 2 && p.views > 0) {
      tips.push(
        "Views arrived but few people acted on them. End with one direct ask, a question or a follow prompt, rather than letting it trail off.",
      );
    }
  }

  if (p.views > 0 && p.shares > p.likes && p.shares > 5) {
    tips.push(
      "It was shared more than it was liked, which is rare and valuable: people are sending it to someone. Formats that answer a specific question do this.",
    );
  }

  return tips.slice(0, 3);
}

/** Seconds to "27m 32s", or "1m 05s", or "9s". */
export function fmtWatchTotal(sec: number): string {
  const s = Math.round(sec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m}m ${String(r).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/**
 * One metric on a card, or null when it was never measured.
 *
 * Every optional figure goes through here, so the rule that an unmeasured
 * metric is absent rather than zero is applied in one place rather than at
 * each call site. Two things can make it absent: no platform on the card
 * reports the metric at all, or the platform reports it and sent a zero that
 * cannot be a result. Reach is the second kind, saves deliberately is not, so
 * a post that genuinely earned no saves still prints "Saves 0". See
 * ZERO_IS_UNMEASURED in packages/core.
 *
 * Watch time passes fmtWatchTotal as the formatter. It is the same rule about
 * the same kind of number, only rendered as "27m 32s" instead of "1,652", and
 * the alternative was a fourth call site quietly keeping its own version of the
 * rule.
 */
export function measured(
  metric: MetricName,
  platforms: readonly string[],
  value: number | null,
  format: (n: number) => string = fmt,
): string | null {
  if (!reportsMetric(metric, platforms)) return null;
  if (value == null) return null;
  if (value === 0 && ZERO_IS_UNMEASURED.has(metric)) return null;
  return format(value);
}

/**
 * The row-aware `measured`.
 *
 * Same rule, asked of the per-platform entries rather than the platform names,
 * so a directly connected channel prints the figures its own API returned even
 * where the platform in general returns none. A channel nobody has authorized
 * has no directMetrics, so it still prints nothing rather than a zero.
 */
function measuredOn(
  metric: MetricName,
  entries: readonly ReportPost["byPlatform"][number][],
  value: number | null,
  format: (n: number) => string = fmt,
): string | null {
  if (!reportsMetricOn(metric, entries)) return null;
  if (value == null) return null;
  if (value === 0 && ZERO_IS_UNMEASURED.has(metric)) return null;
  return format(value);
}

/**
 * A post-level figure, totalled over only the platforms that report it.
 *
 * Reading the post's own aggregate here would fold in the platforms the metric
 * is suppressed for, which for impressions means printing Instagram's views
 * beside them under a second name. sumReported works off the per-platform
 * entries, which is where the honest number is.
 */
function total(
  metric: MetricName,
  p: ReportPost,
  pick: (b: ReportPost["byPlatform"][number]) => number | null,
  format?: (n: number) => string,
): string | null {
  const entries = p.byPlatform ?? [];
  // Row-aware on both halves: sumReported totals only the entries that report
  // the metric, and measuredOn decides whether to print at all from the same
  // entries. Asking the platform names here instead would suppress a connected
  // channel's real figures, which is the bug this pass exists to fix.
  return measuredOn(metric, entries, sumReported(metric, entries, pick), format);
}

/** The per-platform rows on a cross-posted video's card. */
export function platformRows(p: ReportPost): ReportVideo["byPlatform"] {
  if (!p.byPlatform || p.byPlatform.length < 2) return [];
  return p.byPlatform.map((b) => {
    const stats: Array<{ label: string; value: string }> = [
      { label: "Views", value: fmt(b.views) },
    ];
    const add = (
      label: string,
      metric: MetricName,
      value: number | null,
      format?: (n: number) => string,
    ) => {
      // Asked of this one entry, so each platform's row says what that
      // platform actually measured for this video.
      const v = measuredOn(metric, [b], value ?? null, format);
      if (v) stats.push({ label, value: v });
    };
    add("Likes", "likes", b.likes);
    add("Comments", "comments", b.comments);
    add("Shares", "shares", b.shares);
    add("Saves", "saves", b.saves);
    add("Reach", "reach", b.reach);
    add("Impressions", "impressions", b.impressions);
    add("Clicks", "clicks", b.clicks);
    add("Watched", "totalWatch", b.totalWatchSec, fmtWatchTotal);
    add("Followers gained", "follows", b.follows ?? null);
    add("DMs sent", "dms", b.dms ?? null);
    add("Link opens", "dms", b.dmClicks ?? null);
    return { platform: PLATFORM_NAME[b.platform] ?? b.platform, stats };
  });
}

/** The Video breakdown tab: one card per video this period. */
function buildVideos(
  current: ReportPost[],
  series: Map<string, DayPoint[]>,
  from: string,
  to: string,
): ReportVideo[] {
  // Videos only: carousels have their own card and a still image has no
  // watch time for a "Video Breakdown" to break down.
  const vids = current.filter((p) => p.mediaType !== "carousel" && p.mediaType !== "image");
  const medViews = median(vids.map((p) => p.views));
  const engs = vids
    .filter((p) => p.views > 0)
    .map((p) => ((p.likes + p.comments + p.shares) / p.views) * 100);
  const avgEng = engs.length ? engs.reduce((a, b) => a + b, 0) / engs.length : 0;

  return [...vids]
    .sort((a, b) => b.views - a.views)
    .map((p) => {
      const eng = p.views > 0 ? ((p.likes + p.comments + p.shares) / p.views) * 100 : null;
      const watchPct =
        p.avgWatchSec && p.durationSec && p.durationSec > 0
          ? Math.min(100, Math.round((p.avgWatchSec / p.durationSec) * 100))
          : null;
      const sum = seriesSummary(series.get(p.platformKey ?? "") ?? [], p.publishedAt, from, to);
      return {
        title: p.title,
        date: new Date(p.publishedAt).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
        }),
        platforms: p.platforms.map((x) => PLATFORM_NAME[x] ?? x),
        thumb: p.thumbnailUrl ?? null,
        url: p.url ?? null,
        views: fmt(p.views),
        likes: fmt(p.likes),
        comments: fmt(p.comments),
        shares: fmt(p.shares),
        saves: total("saves", p, (b) => b.saves),
        reach: total("reach", p, (b) => b.reach),
        impressions: total("impressions", p, (b) => b.impressions),
        clicks: total("clicks", p, (b) => b.clicks),
        totalWatch: total("totalWatch", p, (b) => b.totalWatchSec, fmtWatchTotal),
        follows: total("follows", p, (b) => b.follows ?? null),
        dms: total("dms", p, (b) => b.dms ?? null),
        dmClicks: total("dms", p, (b) => b.dmClicks ?? null),
        engagement: eng != null ? `${eng.toFixed(1)}%` : null,
        watchPct,
        avgWatch: fmtDur(p.avgWatchSec),
        viewsAdded: sum.added != null ? fmt(sum.added) : null,
        viewsAddedLabel: sum.sinceTracking ? "since we started tracking" : "this period",
        spark: sum.points.map((pt) => pt.views),
        byPlatform: platformRows(p),
        tips: videoTips(p, medViews, avgEng),
      };
    });
}

/** Data-driven action items, used when nothing better is supplied. */
function derivePlanItems(
  current: ReportPost[],
  platforms: Array<{ name: string; share: { pct: number } }>,
  avgWatch: number | null,
): string[] {
  const items: string[] = [];

  const byHour = new Map<number, { total: number; n: number }>();
  for (const p of current) {
    const h = new Date(p.publishedAt).getHours();
    const cell = byHour.get(h) ?? { total: 0, n: 0 };
    cell.total += p.views;
    cell.n += 1;
    byHour.set(h, cell);
  }
  const bestHour = [...byHour.entries()]
    .filter(([, c]) => c.n >= 2)
    .map(([h, c]) => ({ h, avg: c.total / c.n }))
    .sort((a, b) => b.avg - a.avg)[0];
  if (bestHour) {
    const label = `${bestHour.h % 12 === 0 ? 12 : bestHour.h % 12} ${bestHour.h < 12 ? "AM" : "PM"}`;
    items.push(
      `Posts going out around <b>${label}</b> averaged the most views this period. Weighting the schedule toward that window is the cheapest available gain.`,
    );
  }

  const leader = [...platforms].sort((a, b) => b.share.pct - a.share.pct)[0];
  if (leader && leader.share.pct >= 50) {
    items.push(
      `<b>${leader.name}</b> carried ${leader.share.pct}% of views. Worth deliberately testing whether the same cuts can lift a second platform rather than leaning on one.`,
    );
  }

  if (avgWatch != null && avgWatch > 0) {
    items.push(
      `Average watch time sat at <b>${fmtDur(avgWatch)}</b>. Tightening the first 3 seconds is where retention is usually won.`,
    );
  }

  const top = [...current].sort((a, b) => b.views - a.views)[0];
  if (top) {
    // The one operator-typed string in this HTML; a filename with markup in
    // it must read as a filename on the published page, not run as markup.
    const safeTitle = top.title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    items.push(
      `The best performer was <b>${safeTitle}</b>. Producing more in that format is the clearest signal in this month's data.`,
    );
  }

  return items.length ? items : ["No activity this period, so there is nothing to read into yet."];
}
