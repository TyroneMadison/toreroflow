import { z } from "zod";

/**
 * DMs: the rules both sides agree on (F2).
 *
 * Shared because the server enforces them and the screen explains them, and
 * two copies of "when does the reply window close" would disagree the first
 * time one of them changed.
 */

/** Where a contact is in the funnel. Labels are the mockups' (round 2). */
export const DM_STAGES = ["new", "engaged", "qualify", "offer", "link", "won"] as const;
export type DmStage = (typeof DM_STAGES)[number];
export const DM_STAGE_LABEL: Record<DmStage, string> = {
  new: "New",
  engaged: "Engaged",
  qualify: "Qualifying",
  offer: "Offer sent",
  link: "Link sent",
  won: "Customer",
};

export const DM_STATUSES = ["open", "waiting", "done"] as const;
export type DmStatus = (typeof DM_STATUSES)[number];

/** The channels the unified inbox carries. TikTok comes through Zernio only, reply only (TT1). */
export type DmPlatform = "instagram" | "facebook" | "tiktok";
export const dmPlatformOf = (p: string | null | undefined): DmPlatform => (p === "facebook" || p === "tiktok" ? p : "instagram");

/**
 * TikTok's DM rules (Zernio's TikTok inbox docs): a business only replies,
 * up to 10 messages within 48 hours of the person's last message; a message
 * is text up to 6,000 characters or exactly one JPG or PNG up to 3 MB, never
 * both.
 */
export const TIKTOK_DM = {
  windowMs: 48 * 60 * 60 * 1000,
  maxReplies: 10,
  textMax: 6000,
  imageMaxBytes: 3 * 1024 * 1024,
  imageTypes: ["image/jpeg", "image/png"],
} as const;
/** Instagram and Messenger take up to 1,000 characters a message. */
export const DM_TEXT_MAX = 1000;

export type TikTokWindow =
  | { open: true; endsAt: Date; used: number; left: number }
  | { open: false; reason: "never_messaged" | "closed" | "cap"; endsAt: Date | null; used: number; left: number };

/** Their last message and our messages after it, from a thread's messages in any order. */
export function tiktokCounts(messages: Array<{ direction: "in" | "out"; at: Date | null }>): { lastInboundAt: Date | null; outSince: number } {
  const t = (d: Date | null) => d?.getTime() ?? 0;
  const lastIn = messages.filter((m) => m.direction === "in" && m.at).sort((a, b) => t(b.at) - t(a.at))[0]?.at ?? null;
  const outSince = messages.filter((m) => m.direction === "out" && (!lastIn || t(m.at) > lastIn.getTime())).length;
  return { lastInboundAt: lastIn, outSince: lastIn ? outSince : 0 };
}

/** Whether a TikTok reply can go out now: inside 48 hours of their last message, under 10 since it. */
export function tiktokWindow(lastInboundAt: Date | null | undefined, outSince: number, now: Date = new Date()): TikTokWindow {
  const used = Math.max(0, outSince);
  const left = Math.max(0, TIKTOK_DM.maxReplies - used);
  if (!lastInboundAt) return { open: false, reason: "never_messaged", endsAt: null, used, left };
  const endsAt = new Date(lastInboundAt.getTime() + TIKTOK_DM.windowMs);
  if (now >= endsAt) return { open: false, reason: "closed", endsAt, used, left };
  if (!left) return { open: false, reason: "cap", endsAt, used, left };
  return { open: true, endsAt, used, left };
}

/** A refused TikTok send: a machine code for the screen and a sentence for the person. */
export interface DmSendProblem {
  status: number;
  reason: string;
  error: string;
}

const TIKTOK_WINDOW_WHY: Record<"never_messaged" | "closed" | "cap", DmSendProblem> = {
  never_messaged: { status: 400, reason: "tiktok_never_messaged", error: "They have not messaged this account, and TikTok only lets a business reply." },
  closed: { status: 400, reason: "tiktok_window_closed", error: "TikTok only accepts replies within 48 hours of their last message. It opens again when they write." },
  cap: { status: 400, reason: "tiktok_reply_cap", error: "TikTok allows 10 replies after each message they send. All 10 are used: wait for them to write again." },
};

/** What is wrong with this TikTok reply, before anything is sent, or null. */
export function tiktokReplyProblem(input: { text?: string | null; media?: { type: string } | null }, w: TikTokWindow): DmSendProblem | null {
  const text = input.text?.trim() ?? "";
  if (text && input.media) return { status: 400, reason: "tiktok_text_and_image", error: "TikTok sends text or one image per message, not both. Send the text first, then the image." };
  if (!text && !input.media) return { status: 400, reason: "tiktok_empty", error: "Write a message or attach one image." };
  if (text.length > TIKTOK_DM.textMax) return { status: 400, reason: "tiktok_text_too_long", error: "TikTok takes up to 6,000 characters in a message." };
  if (input.media && input.media.type !== "image") return { status: 400, reason: "tiktok_image_only", error: "TikTok takes one JPG or PNG image in a message." };
  return w.open ? null : TIKTOK_WINDOW_WHY[w.reason];
}

/**
 * A TikTok send Zernio refused, in plain English. Zernio answers 400
 * PLATFORM_LIMITATION for an account on the developer app (or not a Business
 * Account) and for text plus an image; a closed window comes back as TikTok's
 * own error. The raw message is never shown.
 */
export function tiktokSendError(e: { status: number; code?: string; message?: string }): DmSendProblem {
  const said = (e.message ?? "").toLowerCase();
  if (e.code === "PLATFORM_LIMITATION") {
    if (/attach|both|image/.test(said)) return { status: 400, reason: "tiktok_text_and_image", error: "TikTok sends text or one image per message, not both." };
    return { status: 400, reason: "tiktok_platform_limitation", error: "TikTok refused this reply. The account must be a TikTok Business Account connected through Zernio, or the 48 hour reply window has closed." };
  }
  if (e.status === 429) return { status: 429, reason: "tiktok_rate_limited", error: "TikTok is limiting replies right now. Nothing was sent: try again in a minute." };
  if (e.status === 400 || e.status === 403 || e.code === "platform_api_error") {
    return { status: 400, reason: "tiktok_refused", error: "TikTok did not accept the reply. The 48 hour window may have closed, or the account may not be a TikTok Business Account." };
  }
  return { status: 502, reason: "tiktok_unavailable", error: "Zernio could not send this TikTok reply right now. Try again in a minute." };
}

/** Meta's standard messaging window after a person's last message. */
export const DM_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The HUMAN_AGENT tag stretches it to 7 days, for apps Meta approved for it. */
export const DM_HUMAN_AGENT_MS = 7 * 24 * 60 * 60 * 1000;

export type ReplyWindow =
  | { open: true; tag: null; endsAt: Date }
  | { open: true; tag: "HUMAN_AGENT"; endsAt: Date }
  | { open: false; reason: "never_messaged" | "closed"; endsAt: Date | null };

/**
 * Whether a reply can go out now, and how.
 *
 * Instagram refuses a message to anyone whose last message to the account is
 * older than 24 hours. Checking here gives the operator a sentence instead of
 * Meta's error code 10, and stops a send that was always going to bounce.
 */
export function replyWindow(
  lastInboundAt: Date | null | undefined,
  now: Date = new Date(),
  humanAgent = false,
): ReplyWindow {
  if (!lastInboundAt) return { open: false, reason: "never_messaged", endsAt: null };
  const std = new Date(lastInboundAt.getTime() + DM_WINDOW_MS);
  if (now < std) return { open: true, tag: null, endsAt: std };
  const ext = new Date(lastInboundAt.getTime() + DM_HUMAN_AGENT_MS);
  if (humanAgent && now < ext) return { open: true, tag: "HUMAN_AGENT", endsAt: ext };
  return { open: false, reason: "closed", endsAt: humanAgent ? ext : std };
}

/**
 * Whether an id can be a post on this platform, for a DM campaign's scope.
 *
 * Instagram media ids are long numbers (17895695668004550); Facebook post ids
 * are a number or "pageId_postId". A YouTube video id (11 characters with
 * letters) is neither, which is the recon bug: the old picker sent those, so a
 * scoped campaign listened on a post that does not exist and never fired.
 */
export function isPlatformPostId(platform: string, id: string): boolean {
  if (platform === "instagram") return /^\d{8,25}$/.test(id);
  if (platform === "facebook") return /^\d{5,25}(_\d{5,25})?$/.test(id);
  return false;
}

const tagName = z.string().trim().min(1).max(40);

/** A reply. Text, an image (or other media by URL), or both. */
export const dmReplySchema = z
  .object({
    /** Instagram and Messenger stop at DM_TEXT_MAX (the route checks); TikTok at 6,000. */
    text: z.string().trim().max(TIKTOK_DM.textMax).optional(),
    media: z
      .object({
        type: z.enum(["image", "video", "audio", "file"]),
        /** Instagram fetches it, so it has to be public https. */
        url: z.string().url().max(2000).refine((u) => u.startsWith("https://"), "media must be an https URL"),
      })
      .optional(),
    /** Quote one of the thread's messages (its platform id). */
    replyTo: z.string().max(200).optional(),
    /** The AI draft this reply came from (F5), for the as-is or edited count. */
    draftId: z.string().max(40).optional(),
  })
  .refine((b) => !!b.text || !!b.media, { message: "a reply needs text or media" });
export type DmReplyInput = z.infer<typeof dmReplySchema>;

/** Thread edits. Stage, tags and notes belong to the contact; status to the thread. */
export const dmThreadPatchSchema = z
  .object({
    status: z.enum(DM_STATUSES).optional(),
    stage: z.enum(DM_STAGES).optional(),
    /** The whole set, replacing what was there. */
    tags: z.array(tagName).max(20).optional(),
    notes: z.string().max(4000).nullable().optional(),
  })
  .strict();
export type DmThreadPatch = z.infer<typeof dmThreadPatchSchema>;

export const dmContactPatchSchema = z
  .object({
    stage: z.enum(DM_STAGES).optional(),
    tags: z.array(tagName).max(20).optional(),
    notes: z.string().max(4000).nullable().optional(),
    optIn: z.boolean().optional(),
    displayName: z.string().trim().max(120).nullable().optional(),
  })
  .strict();
export type DmContactPatch = z.infer<typeof dmContactPatchSchema>;

/** Contacts select mode (F3): one stage and tag change for many people at once. */
export const dmContactBulkSchema = z
  .object({
    ids: z.array(z.string().min(1).max(64)).min(1).max(500),
    stage: z.enum(DM_STAGES).optional(),
    addTags: z.array(tagName).max(20).optional(),
    removeTags: z.array(tagName).max(20).optional(),
  })
  .strict()
  .refine((b) => !!b.stage || !!b.addTags?.length || !!b.removeTags?.length, { message: "nothing to change" });
export type DmContactBulk = z.infer<typeof dmContactBulkSchema>;

/** One attachment as the screen draws it. url is our media proxy, never the CDN. */
export interface DmAttachmentView {
  type: string;
  url: string | null;
  preview?: string | null;
  title?: string | null;
  link?: string | null;
}

export interface DmContactView {
  id: string;
  displayName: string | null;
  handle: string | null;
  avatarUrl: string | null;
  stage: DmStage;
  tags: string[];
  notes: string | null;
  optIn: boolean;
  lastSeenAt: string | null;
}

/** One row of the unified inbox, whichever transport it came through. */
export interface DmThreadView {
  id: string;
  source: "native" | "zernio";
  platform: DmPlatform;
  /** Our SocialAccount id. */
  accountId: string;
  accountHandle: string;
  status: DmStatus;
  unread: number;
  pausedAt: string | null;
  lastMessageAt: string | null;
  lastPreview: string | null;
  lastDirection: "in" | "out" | null;
  /** Native threads and TikTok (48 hours); Zernio applies Meta's window on its side. */
  windowEndsAt: string | null;
  /** TikTok: replies left of 10 since their last message, when the thread was just read. Missing elsewhere. */
  repliesLeft?: number | null;
  /** Can a reply go out from here at all. Messenger: only in an existing thread. */
  canReply: boolean;
  contact: DmContactView;
  /** AI replies (F5) in this one chat. */
  ai: { off: boolean; handoffAt: string | null; handoffReason: string | null; pausedUntil: string | null };
  /** AI Responder: the chat's one label, a value of DM_AI_LABELS (dmAi.ts). Missing on older servers. */
  aiLabel?: string | null;
  /** AI Responder: the newest message here was written by the AI. */
  lastByAi?: boolean;
}

/** GET /clients/:id/dm/threads/:threadId: the details pane's Activity. */
export interface DmThreadActivity {
  /** Messages in the thread, both ways. */
  messages: number;
  /** False when the thread was too long to count to its start: "at least" `messages`. Missing on older servers (exact). */
  messagesExact?: boolean;
  /** When the person first reached the account here. */
  firstSeenAt: string | null;
  /** What started it: "Story reply", "Story mention", "Direct message". Null when unknown (Zernio). */
  cameFrom: string | null;
}

/** One row of the Contacts list: the person, their account and their thread's last line. */
export interface DmContactRow extends DmContactView {
  platform: DmPlatform;
  accountId: string;
  accountHandle: string;
  threadId: string | null;
  firstSeenAt: string;
  lastPreview: string | null;
  lastMessageAt: string | null;
  lastDirection: "in" | "out" | null;
  unread: number;
  windowEndsAt: string | null;
}

export interface DmMessageView {
  id: string;
  externalId: string;
  direction: "in" | "out";
  text: string | null;
  attachments: DmAttachmentView[];
  replyTo: string | null;
  reactions: Record<string, string> | null;
  unsent: boolean;
  edited: boolean;
  transcript: string | null;
  status: "sent" | "failed";
  error: string | null;
  sentAt: string | null;
  /** AI Responder: set when the AI wrote this message, to the kind of its draft ("reply", "handoff"). Only the team sees it. */
  ai?: string | null;
}
