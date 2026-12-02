import type { FunnelSort } from "@toreroflow/core";
import { fmt } from "../components/analytics/fmt";
import { PLATFORM_LABELS } from "./platforms";

/** The table's columns (L3 lead funnel): each sorts, numbers first-click descending. */
export const FUNNEL_COLS: Array<{ key: FunnelSort; label: string; first: "asc" | "desc"; num?: boolean }> = [
  { key: "rank", label: "#", first: "asc" },
  { key: "title", label: "Video", first: "asc" },
  { key: "views", label: "Views", first: "desc", num: true },
  { key: "visits", label: "Visits", first: "desc", num: true },
  { key: "leads", label: "Leads", first: "desc", num: true },
  { key: "visitRate", label: "Leads / visits", first: "desc", num: true },
  { key: "viewRate", label: "Leads / views", first: "desc", num: true },
];

/** The phone's sort choices: one select, each a column and its natural direction. */
export const PHONE_SORTS: Array<{ id: string; label: string; key: FunnelSort; dir: "asc" | "desc" }> = [
  { id: "rank", label: "Most leads", key: "rank", dir: "asc" },
  { id: "views", label: "Most views", key: "views", dir: "desc" },
  { id: "visits", label: "Most visits", key: "visits", dir: "desc" },
  { id: "visitRate", label: "Best leads per visit", key: "visitRate", dir: "desc" },
  { id: "viewRate", label: "Best leads per view", key: "viewRate", dir: "desc" },
  { id: "title", label: "Title, A to Z", key: "title", dir: "asc" },
];

/** A header click: the same column flips, a new one starts in its natural direction. */
export function nextSort(cur: { key: FunnelSort; dir: "asc" | "desc" }, key: FunnelSort): { key: FunnelSort; dir: "asc" | "desc" } {
  if (cur.key === key) return { key, dir: cur.dir === "asc" ? "desc" : "asc" };
  return { key, dir: FUNNEL_COLS.find((c) => c.key === key)?.first ?? "desc" };
}

/** "Instagram 1.2K · YouTube 800", most viewed first; empty when no platform has views yet. */
export function perPlatformLine(views: Record<string, number>): string {
  return Object.entries(views)
    .sort((a, b) => b[1] - a[1])
    .map(([p, v]) => `${(PLATFORM_LABELS as Record<string, string>)[p] ?? p} ${fmt(v)}`)
    .join(" · ");
}
