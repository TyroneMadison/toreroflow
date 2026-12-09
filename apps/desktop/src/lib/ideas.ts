/*
 * Pure helpers behind the ideas screens (monthly report, insights and best
 * time, failed posts, Sunra carousels). No DOM and no fetch, so ideas.check.ts runs
 * them under plain node.
 */

/** Every time on these screens is Eastern, the way the clients talk about it. */
export const ET = "America/New_York";

/* ---- time ---- */

const etFmt = new Intl.DateTimeFormat("en-US", { timeZone: ET, weekday: "short", hour: "numeric", hourCycle: "h23" });
const DAY_INDEX: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** Day of week (Mon = 0) and hour (0 to 23) of an instant, in ET. */
export function etDayHour(iso: string): { day: number; hour: number } {
  const parts = etFmt.formatToParts(new Date(iso));
  const day = DAY_INDEX[parts.find((p) => p.type === "weekday")!.value]!;
  const hour = Number(parts.find((p) => p.type === "hour")!.value) % 24;
  return { day, hour };
}

/** "6 PM", "12 AM". */
export function hourLabel(h: number): string {
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
}

/** "Oct 29, 6:00 PM ET". */
export function fmtEt(iso: string, withDate = true): string {
  const s = new Date(iso).toLocaleString("en-US", {
    timeZone: ET,
    ...(withDate ? { month: "short", day: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
  });
  return `${s} ET`;
}

/* ---- monthly report ---- */

/** The month that just ended, in ET, as YYYY-MM. */
export function previousMonth(now = new Date()): string {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: ET, year: "numeric", month: "2-digit" })
    .format(now)
    .split("-")
    .map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** The n months before this one, newest first. */
export function recentMonths(n: number, now = new Date()): string[] {
  const out = [previousMonth(now)];
  while (out.length < n) {
    const [y, m] = out[out.length - 1]!.split("-").map(Number) as [number, number];
    out.push(m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`);
  }
  return out;
}

/** "October 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
}

/** The next 1st of the month in ET, as "Nov 1". */
export function nextRunLabel(now = new Date()): string {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: ET, year: "numeric", month: "2-digit" })
    .format(now)
    .split("-")
    .map(Number) as [number, number];
  return new Date(Date.UTC(m === 12 ? y + 1 : y, m % 12, 1, 12)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}

/** 212K, 1.4M, 950. */
export function compact(n: number): string {
  const a = Math.abs(n);
  if (a >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (a >= 10_000) return `${Math.round(n / 1000)}K`;
  if (a >= 1_000) return `${+(n / 1000).toFixed(1)}K`;
  return String(Math.round(n));
}

/* ---- best time to post ---- */

/** Three-hour bands, labelled by their start. */
export const BANDS = [0, 3, 6, 9, 12, 15, 18, 21] as const;
export const ENOUGH_POSTS = 20;
export const WINDOW_DAYS = 90;

export interface Slot {
  day: number;
  band: number;
  avg: number;
  posts: number;
  /** Percent above the average post. */
  uplift: number;
}
export interface BestTime {
  /** avg views per post, [day][band], null where nothing was posted. */
  grid: (number | null)[][];
  max: number;
  count: number;
  enough: boolean;
  slots: Slot[];
}

/**
 * Average views per post by ET day and three-hour band, over the last 90
 * days, and the three best cells against the overall average. A cell with one
 * post can top the list on luck alone, so slots need two.
 */
export function bestTime(posts: { publishedAt: string; views: number }[], now = new Date()): BestTime {
  const since = now.getTime() - WINDOW_DAYS * 86_400_000;
  const cells = DAYS.map(() => BANDS.map(() => ({ n: 0, total: 0 })));
  let n = 0;
  let total = 0;
  for (const p of posts) {
    const t = new Date(p.publishedAt).getTime();
    if (!(t >= since && t <= now.getTime())) continue;
    const { day, hour } = etDayHour(p.publishedAt);
    const c = cells[day]![Math.floor(hour / 3)]!;
    c.n++;
    c.total += p.views;
    n++;
    total += p.views;
  }
  const overall = n ? total / n : 0;
  const grid = cells.map((row) => row.map((c) => (c.n ? c.total / c.n : null)));
  const slots: Slot[] = [];
  cells.forEach((row, day) =>
    row.forEach((c, b) => {
      if (c.n < 2) return;
      const avg = c.total / c.n;
      slots.push({ day, band: BANDS[b]!, avg, posts: c.n, uplift: overall ? Math.round((avg / overall - 1) * 100) : 0 });
    }),
  );
  slots.sort((a, b) => b.avg - a.avg);
  return {
    grid,
    max: Math.max(0, ...grid.flat().map((v) => v ?? 0)),
    count: n,
    enough: n >= ENOUGH_POSTS,
    slots: slots.slice(0, 3).filter((s) => s.uplift > 0),
  };
}

/** "Thu 6 to 9 PM ET". */
export function slotLabel(s: { day: number; band: number }): string {
  const end = (s.band + 3) % 24;
  const a = hourLabel(s.band);
  const b = hourLabel(end);
  const sameHalf = a.slice(-2) === b.slice(-2);
  return `${DAYS[s.day]} ${sameHalf ? a.slice(0, -3) : a} to ${b} ET`;
}

/* ---- merged insights ---- */

export const SOURCE_LABEL: Record<string, string> = {
  zernio: "Zernio",
  instagram: "Instagram API",
  youtube: "YouTube API",
  tiktok: "TikTok API",
  toreroflow: "Toreroflow",
};

/** Merged rows grouped for a table: one row per metric, one column per platform plus total. */
export function insightTable<T extends { metric: string; platform?: string }>(rows: T[]): { metric: string; cells: Record<string, T> }[] {
  const by = new Map<string, Record<string, T>>();
  for (const r of rows) {
    const cells = by.get(r.metric) ?? {};
    cells[r.platform ?? "total"] = r;
    by.set(r.metric, cells);
  }
  return [...by.entries()].map(([metric, cells]) => ({ metric, cells }));
}

/* ---- failed posts ---- */

export const RETRY_OUTCOME: Record<"queued" | "already_live" | "needs_reconnect", string> = {
  queued: "Queued again. It posts on the next run.",
  already_live: "It was already live. Nothing was re-uploaded.",
  needs_reconnect: "The account needs reconnecting first.",
};

/* ---- Sunra carousels ---- */

export function maxSlides(platform: "instagram" | "tiktok"): number {
  return platform === "instagram" ? 10 : 20;
}

/**
 * What a failed Sunra call means for the operator, by status. 503 is the
 * server having no Sunra key; 502 is Sunra itself failing or unreachable.
 */
export function sunraProblem(status: number | null, message: string): { text: string; notConnected?: true; newPrice?: true } {
  if (status === 503) return { text: "Sunra is not connected on the server yet. Pricing works; building does not.", notConnected: true };
  if (status === 502) return { text: `Sunra did not answer properly: ${message}. Nothing was charged for a failed build. Try again in a minute.` };
  if (status === 403) return { text: "Sunra spending is OFF. Turn it on to build." };
  if (status === 410 || status === 409) return { text: `${message}. Get a new price.`, newPrice: true };
  if (status === 400) return { text: `Sunra cannot build that: ${message}.`, newPrice: true };
  return { text: message };
}

/** Models that can make this platform's slide shape. An empty list means Sunra did not say, so the model stays. */
export function modelsFor<T extends { supportedAspectRatios: string[] }>(models: T[], platform: "instagram" | "tiktok"): T[] {
  const ratio = platform === "instagram" ? "4:5" : "9:16";
  return models.filter((m) => !m.supportedAspectRatios.length || m.supportedAspectRatios.includes(ratio));
}
