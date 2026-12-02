/**
 * Platform-labeled metric footnotes for the monthly report (L3, item 23,
 * Torerone only): what a "view" or a "reach" means on each platform, so a
 * reader comparing LinkedIn with YouTube knows the counts are not the same
 * kind of number. Every sentence is backed by a quote in the L3 evidence
 * (sources.md):
 * - LinkedIn member video plays "for at least 2 seconds" (memberCreatorVideoAnalytics);
 *   company page videos "at least 3 seconds" (videoAnalytics); members reached
 *   "Repeat views aren't counted" (LinkedIn Help a701208).
 * - YouTube "Views are counted the moment a video starts to play"; Shorts count
 *   every "play or replay" since 31 March 2025; co-viewing estimates from November 2026.
 * - Instagram "The number of times your content was played or displayed".
 * - TikTok "Number of views of the video", no minimum watch time stated.
 */

export interface MetricFootnote {
  platform: string;
  /** "LinkedIn", "YouTube", ... or "All platforms". */
  label: string;
  text: string;
}

const NOTES: Record<string, string[]> = {
  linkedin: [
    "A video view on a personal profile counts when the video plays for at least 2 seconds, as in the LinkedIn app; auto-replays count once. LinkedIn counts company page videos at 3 seconds instead.",
    "Impressions count every time the post was shown. Members reached counts distinct people and Pages, repeat views not included, so it is usually lower.",
  ],
  youtube: [
    "YouTube counts a view the moment a video starts to play. Shorts replays count as new views since March 31, 2025, and from November 2026 public counts also estimate people watching together on a TV.",
  ],
  instagram: ["Instagram counts views as the times a reel or video was played, or a post was on screen. Reach is the estimated number of unique accounts that saw it."],
  tiktok: ["TikTok reports views as the total times a video was viewed, with no minimum watch time stated, so they are not directly comparable with other platforms."],
};

const LABEL: Record<string, string> = { linkedin: "LinkedIn", youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok" };
const ORDER = ["linkedin", "youtube", "instagram", "tiktok"];

/**
 * The footnotes for the platforms on a report: one line for all platforms
 * when there are two or more, then each platform's own, LinkedIn first.
 * Empty when none of the four is on the report.
 */
export function metricFootnotes(platforms: readonly string[]): MetricFootnote[] {
  const have = ORDER.filter((p) => platforms.includes(p));
  const notes = have.flatMap((p) => NOTES[p]!.map((text) => ({ platform: p, label: LABEL[p]!, text })));
  if (have.length > 1) notes.unshift({ platform: "all", label: "All platforms", text: "Each platform defines a view its own way, so compare views within a platform, not across platforms." });
  return notes;
}
