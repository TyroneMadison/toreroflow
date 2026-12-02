/**
 * The lead funnel per video (L3, items 22 and 24, Torerone only): views on
 * every platform, landing page visits, leads and the two conversion rates,
 * ranked by leads; and the month's top video by leads for the report.
 */
import { UTM_SOURCE_LABEL, type UtmSource } from "./triggers";

export interface FunnelInput {
  pageId: string;
  slug: string;
  title: string;
  thumbUrl: string | null;
  calendarPostId: string | null;
  /** Views of the video's posts, per platform (instagram, youtube, ...). */
  views: Record<string, number>;
  /** Landing page visits (page views, not unique people). */
  visits: number;
  leads: number;
}

export interface FunnelRow extends FunnelInput {
  viewsTotal: number;
  /** leads / visits, 0..1, null with no visits. */
  visitRate: number | null;
  /** leads / views, 0..1, null with no views. */
  viewRate: number | null;
  /** 1 is the most leads; videos with the same leads share a rank. */
  rank: number;
}

export type FunnelSort = "rank" | "title" | "views" | "visits" | "leads" | "visitRate" | "viewRate";

const rate = (a: number, b: number): number | null => (b > 0 ? Math.min(1, a / b) : null);
const byNullable = (a: number | null, b: number | null) => (a ?? -1) - (b ?? -1);

/** Most leads first; then the better visit rate, more visits, more views, and title. */
function leadOrder(a: FunnelRow, b: FunnelRow): number {
  return b.leads - a.leads || byNullable(b.visitRate, a.visitRate) || b.visits - a.visits || b.viewsTotal - a.viewsTotal || a.title.localeCompare(b.title);
}

/** One row per landing page video, ranked by leads (ties share a rank: 1, 1, 3). */
export function buildFunnel(inputs: readonly FunnelInput[]): FunnelRow[] {
  const rows = inputs.map((i) => {
    const viewsTotal = Object.values(i.views).reduce((n, v) => n + (Number.isFinite(v) ? v : 0), 0);
    return { ...i, viewsTotal, visitRate: rate(i.leads, i.visits), viewRate: rate(i.leads, viewsTotal), rank: 0 };
  });
  rows.sort(leadOrder);
  rows.forEach((r, idx) => {
    r.rank = idx > 0 && rows[idx - 1]!.leads === r.leads ? rows[idx - 1]!.rank : idx + 1;
  });
  return rows;
}

/** The table's column sort. Rank (leads) is the default; equal values keep the lead order. */
export function sortFunnel(rows: readonly FunnelRow[], key: FunnelSort, dir: "asc" | "desc"): FunnelRow[] {
  const pick: Record<FunnelSort, (r: FunnelRow) => number | string | null> = {
    rank: (r) => r.rank,
    title: (r) => r.title.toLowerCase(),
    views: (r) => r.viewsTotal,
    visits: (r) => r.visits,
    leads: (r) => r.leads,
    visitRate: (r) => r.visitRate,
    viewRate: (r) => r.viewRate,
  };
  const base = [...rows].sort(leadOrder);
  const sign = dir === "asc" ? 1 : -1;
  return base
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const x = pick[key](a.r);
      const y = pick[key](b.r);
      let c = 0;
      if (typeof x === "string" && typeof y === "string") c = x.localeCompare(y);
      else c = ((x as number | null) ?? -1) - ((y as number | null) ?? -1);
      return c * sign || a.i - b.i;
    })
    .map((x) => x.r);
}

/**
 * Views per platform for one video, from Measure's own posts: each of the
 * video's platform posts ("platform:id", the key Measure puts on every post)
 * looked up in the same list the screen shows, so the funnel and the screen
 * never disagree. A post Measure does not have yet adds nothing.
 */
export function funnelViews(
  keys: readonly string[],
  posts: ReadonlyArray<{ platformKey?: string | null; views: number; byPlatform?: ReadonlyArray<{ platform: string; views: number }> }>,
): Record<string, number> {
  const byKey = new Map(posts.filter((p) => p.platformKey).map((p) => [p.platformKey!, p]));
  const out: Record<string, number> = {};
  for (const key of new Set(keys)) {
    const p = byKey.get(key);
    if (!p) continue;
    const platform = key.slice(0, key.indexOf(":"));
    const v = p.byPlatform?.find((b) => b.platform === platform)?.views ?? p.views;
    out[platform] = (out[platform] ?? 0) + (Number.isFinite(v) ? v : 0);
  }
  return out;
}

/** A conversion rate for people: "12%", "4.5%", "0.08%", or "-" when there is nothing to divide by. */
export function funnelRate(r: number | null): string {
  if (r === null) return "-";
  const pct = r * 100;
  if (pct === 0) return "0%";
  if (pct < 1) return `${pct.toFixed(2)}%`;
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

// ---------------------------------------------------------------------------
// Item 24: the month's top video by leads
// ---------------------------------------------------------------------------

export interface LeadEvent {
  pageId: string;
  createdAt: Date | string;
  /** The lead's first-touch utm_source (or the link's platform), lower case, or null. */
  source: string | null;
}
export interface VisitDay {
  pageId: string;
  /** YYYY-MM-DD (UTC). */
  day: string;
  count: number;
}
export interface TopLeadVideo {
  pageId: string;
  slug: string;
  title: string;
  thumbUrl: string | null;
  leads: number;
  visits: number;
  /** leads / visits in the period, 0..1, null with no visits. */
  rate: number | null;
  /** Where those leads came from (utm_source), most first. */
  sources: Array<{ source: string; label: string; leads: number }>;
}

/** The label a utm_source reads as on the report. */
export function sourceLabel(source: string | null): string {
  if (!source) return "Direct or unknown";
  const s = source.toLowerCase();
  if (s in UTM_SOURCE_LABEL) return UTM_SOURCE_LABEL[s as UtmSource];
  if (s === "facebook") return "Facebook";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * The video whose landing page brought the most leads between from and to,
 * with its conversion (leads over visits in the same days) and where the
 * leads came from. Ties go to the better conversion, then more visits, then
 * the title. Null when the period has no leads at all.
 */
export function topVideoByLeads(
  pages: ReadonlyArray<{ id: string; slug: string; title: string; thumbUrl: string | null }>,
  leads: readonly LeadEvent[],
  visits: readonly VisitDay[],
  from: Date,
  to: Date,
): TopLeadVideo | null {
  const lo = from.toISOString().slice(0, 10);
  const hi = to.toISOString().slice(0, 10);
  const inPeriod = leads.filter((l) => {
    const t = +new Date(l.createdAt);
    return t >= +from && t <= +to;
  });
  const rows = pages
    .map((p) => {
      const mine = inPeriod.filter((l) => l.pageId === p.id);
      const v = visits.filter((x) => x.pageId === p.id && x.day >= lo && x.day <= hi).reduce((n, x) => n + x.count, 0);
      const counts = new Map<string, number>();
      for (const l of mine) {
        const k = l.source?.toLowerCase() || "";
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      const sources = [...counts.entries()]
        .map(([source, n]) => ({ source: source || "direct", label: sourceLabel(source || null), leads: n }))
        .sort((a, b) => b.leads - a.leads || a.label.localeCompare(b.label));
      return { pageId: p.id, slug: p.slug, title: p.title, thumbUrl: p.thumbUrl, leads: mine.length, visits: v, rate: rate(mine.length, v), sources };
    })
    .filter((r) => r.leads > 0)
    .sort((a, b) => b.leads - a.leads || byNullable(b.rate, a.rate) || b.visits - a.visits || a.title.localeCompare(b.title));
  return rows[0] ?? null;
}
