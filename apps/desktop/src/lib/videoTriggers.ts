import { fillFormLink, fillText, fillVideo, FORM_LINK_VAR, type VideoEntryView, type VideoTab } from "@toreroflow/core";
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
export function previewMessage(message: string, opts: { title: string; formLink: string | null; appendFormLink: boolean; name?: string; username?: string }): string {
  const who = { name: opts.name ?? "Jordan Reyes", username: opts.username ?? "jordan_r" };
  return fillFormLink(fillVideo(fillText(message, who), { title: opts.title, link: "" }), opts.formLink, opts.appendFormLink);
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
  saved: Pick<VideoEntryView, "keyword" | "message" | "appendFormLink" | "platforms">,
  draft: { keyword: string; message: string; appendFormLink: boolean; platforms: string[] },
): boolean {
  const on = saved.platforms.filter((p) => p.on).map((p) => p.platform).sort().join(",");
  return saved.keyword !== draft.keyword.trim() || saved.message !== draft.message.trim() || saved.appendFormLink !== draft.appendFormLink || on !== [...draft.platforms].sort().join(",");
}
