import { entryFields, fillFormLink, fillKeywordSlug, fillText, fillVideo, FORM_LINK_VAR, rateLabel, SAMPLE_MERGE, type EntrySafety, type VideoEntryView, type VideoHealth, type VideoStats, type VideoTab } from "@toreroflow/core";
import { groupByPost, type PostGroup } from "./postGroups";
import type { PostTargetInfo } from "./api";

/**
 * Video keyword triggers in Create > Workflows (J1, Torerone only): the
 * screen's own rules for the calendar video picker, the message box and the
 * commenter preview. Pure, so videoTriggers.check.ts can pin them.
 */

/** GET /clients/:id/triggers/videos: one calendar video with its platforms in the calendar card's shape. */
export interface PickerVideo {
  postId: string;
  title: string;
  thumbUrl: string | null;
  tab: VideoTab;
  landingSlug: string | null;
  targets: Array<PostTargetInfo & { socialAccountId: string; linkable: boolean }>;
  /** L1: the conversion badges and the reply problem on the card (absent from an older API). */
  stats?: VideoStats;
  health?: VideoHealth;
}

/** L1: the card's conversion badges, short enough for a 360px phone. */
export function badgeItems(s: VideoStats | undefined): Array<{ id: "replies" | "clicks" | "leads" | "rate"; text: string; title: string }> {
  if (!s) return [];
  const n = (v: number, one: string, many: string) => `${v.toLocaleString("en-US")} ${v === 1 ? one : many}`;
  const out: ReturnType<typeof badgeItems> = [
    { id: "replies", text: n(s.replies, "reply", "replies"), title: "Replies and DMs sent for this video" },
    { id: "clicks", text: n(s.visits, "click", "clicks"), title: "Visits to the video's landing page" },
    { id: "leads", text: n(s.leads, "lead", "leads"), title: "People who filled in the form" },
  ];
  // No clicks yet: no rate (leads from before clicks were counted would read as a false percentage).
  if (s.rate !== null) out.push({ id: "rate", text: rateLabel(s.rate), title: "Leads divided by clicks" });
  return out;
}

/** L1: moves a reply variant up (-1) or down (+1); out of range leaves the list as it is. */
export function moveItem<T>(list: T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** L1: "guide, Link\nfree guide" as words: trimmed, no blanks, no repeats (any case), at most 60 characters each. */
export function parseWords(text: string, max = 20): string[] {
  const out: string[] = [];
  for (const w of text.split(/[,\n]/)) {
    const t = w.trim().slice(0, 60);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, max);
}

/** L1: the summary line of the Reply safety section. */
export function safetySummary(s: EntrySafety, cap: number | null): string {
  const parts = [`Waits ${s.delayMinSec} to ${s.delayMaxSec} s`];
  if (cap !== null) parts.push(`${cap} replies an hour`);
  parts.push(s.autoPauseAfter > 0 ? `pauses after ${s.autoPauseAfter} failures` : "never pauses itself");
  return parts.join(", ");
}

/** L1: the quota bar's fill, 0 to 100. */
export const quotaPct = (q: { units: number; budget: number }): number => Math.max(0, Math.min(100, Math.round((q.units / Math.max(1, q.budget)) * 100)));

/** L1: the dry run's details for one platform, in words. */
export interface PipelineView {
  link: string | null;
  delaySec: number | null;
  hourly: { used: number; cap: number; wouldQueue: boolean } | null;
  quota: { repliesLeft: number; wouldQueue: boolean; resetsAt: string; line: string } | null;
  posted: false;
}
export function pipelineLines(r: { variant: { index: number; of: number } | null; pipeline?: PipelineView; wouldSend?: { text: string } | null }): string[] {
  const out: string[] = [];
  if (r.variant && r.variant.of > 1) out.push(`Variant ${r.variant.index + 1} of ${r.variant.of}`);
  const p = r.pipeline;
  if (!p) return out;
  if (p.delaySec !== null) out.push(`Waits ${p.delaySec} s first`);
  if (p.hourly) out.push(p.hourly.wouldQueue ? `This hour's cap is full (${p.hourly.cap}): it would wait in the queue` : `This hour: ${p.hourly.used} of ${p.hourly.cap} replies`);
  if (p.quota) out.push(p.quota.wouldQueue ? "Over today's YouTube quota: it would wait for midnight Pacific" : `YouTube quota: ${p.quota.line}`);
  if (p.link && !r.wouldSend?.text.includes(p.link)) out.push(`Link: ${p.link}`);
  return out;
}

/** The calendar card group for a picker video: the calendar's own grouping (earliest platform leads). */
export function cardGroup(v: PickerVideo): PostGroup | null {
  return groupByPost(v.targets)[0] ?? null;
}

/** The videos on a tab, filtered by the search box (title words, any case), soonest first; Previous newest first. */
export function pickerList(videos: PickerVideo[], tab: VideoTab, search: string): PickerVideo[] {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const at = (v: PickerVideo) => {
    const g = cardGroup(v);
    return g?.lead.scheduledAt ? new Date(g.lead.scheduledAt).getTime() : 0;
  };
  return videos
    .filter((v) => v.tab === tab && words.every((w) => v.title.toLowerCase().includes(w)))
    .sort((a, b) => (tab === "previous" ? at(b) - at(a) : at(a) - at(b)));
}

/** Puts a variable where the caret is (or at the end), with a space either side when needed. */
export function insertToken(text: string, token: string, start = text.length, end = start): { text: string; caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const pre = before && !/\s$/.test(before) ? " " : "";
  const post = after && !/^\s/.test(after) ? " " : "";
  const out = `${before}${pre}${token}${post}${after}`;
  return { text: out, caret: (before + pre + token).length };
}

export const hasFormLinkVar = (text: string) => text.includes(FORM_LINK_VAR);

/**
 * What a commenter reads: the names, the video title and the form link filled
 * in the way the worker does it. No landing page: no link (never a made-up one).
 */
export function previewMessage(message: string, opts: { title: string; formLink: string | null; appendFormLink: boolean; name?: string; username?: string; keyword?: string; slug?: string | null }): string {
  const who = { name: opts.name ?? SAMPLE_MERGE.name, username: opts.username ?? SAMPLE_MERGE.username };
  // L1: {keyword} and {slug} with the typed keyword and the video's slug (sample values without them).
  const ks = fillKeywordSlug(fillText(message, who), { keyword: opts.keyword || SAMPLE_MERGE.keyword, slug: opts.slug ?? SAMPLE_MERGE.slug });
  return fillFormLink(fillVideo(ks, { title: opts.title, link: "" }), opts.formLink, opts.appendFormLink);
}

/** The line under the chips: what each switched-on platform really sends, and what cannot switch on. */
export function deliveryLines(entry: Pick<VideoEntryView, "platforms">, on: string[]): string[] {
  const out: string[] = [];
  for (const p of entry.platforms) {
    if (on.includes(p.platform) && p.available) out.push(`${p.label}: ${p.note}`);
    else if (!p.available && p.reason) out.push(`${p.label}: ${p.reason}`);
  }
  return out;
}

/** What Save would change, for the button: nothing to save, or turn on and off. */
export function entryDirty(
  saved: Pick<VideoEntryView, "keyword" | "message" | "appendFormLink" | "platforms"> & Partial<Pick<VideoEntryView, "replies" | "safety">>,
  draft: { keyword: string; message: string; appendFormLink: boolean; platforms: string[]; replies?: string[]; safety?: EntrySafety; caps?: Record<string, number> },
): boolean {
  const on = saved.platforms.filter((p) => p.on).map((p) => p.platform).sort().join(",");
  // L1: the DM counts only while a DM platform is on, the variants only while a reply platform (or X) is.
  const fields = entryFields(draft.platforms);
  if (saved.keyword !== draft.keyword.trim() || (fields.dm && saved.message !== draft.message.trim()) || saved.appendFormLink !== draft.appendFormLink || on !== [...draft.platforms].sort().join(",")) return true;
  if (draft.replies && fields.replies && JSON.stringify((saved.replies ?? []).map((r) => r.trim())) !== JSON.stringify(draft.replies.map((r) => r.trim()).filter(Boolean))) return true;
  if (draft.safety && saved.safety && JSON.stringify(saved.safety) !== JSON.stringify(draft.safety)) return true;
  if (draft.caps) for (const p of saved.platforms) if (p.accountId && p.hourlyCap != null && draft.caps[p.accountId] !== undefined && draft.caps[p.accountId] !== p.hourlyCap) return true;
  return false;
}
