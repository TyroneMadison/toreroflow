import { z } from "zod";
import { PLATFORMS, type Platform } from "./types";

export const platformSchema = z.enum(PLATFORMS);

export const registerSchema = z.object({
  agencyName: z.string().min(1).max(120),
  email: z.string().email(),
  password: z.string().min(8).max(200),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const createClientSchema = z.object({
  name: z.string().min(1).max(120),
  plan: z.string().max(60).optional(),
});
export type CreateClientInput = z.infer<typeof createClientSchema>;

/**
 * Contact details for a client. Every field is optional and nullable so any
 * one of them can be cleared without supplying the others, and the email is
 * only validated when it is actually present.
 */
export const contactSchema = z.object({
  contactName: z.string().max(120).nullish(),
  contactEmail: z.union([z.string().email().max(200), z.literal("")]).nullish(),
  contactPhone: z.string().max(40).nullish(),
});
export type ContactInput = z.infer<typeof contactSchema>;

export const connectAccountSchema = z.object({
  handle: z.string().min(1).max(120).optional(),
});
export type ConnectAccountInput = z.infer<typeof connectAccountSchema>;

export const createWorkflowSchema = z.object({
  name: z.string().min(1).max(120),
  sourcePlatform: platformSchema,
  destinations: z.array(platformSchema).min(1),
});
export type CreateWorkflowInput = z.infer<typeof createWorkflowSchema>;

export const instagramOptionsSchema = z.object({
  trial: z.boolean().optional(),
  graduationStrategy: z.enum(["MANUAL", "SS_PERFORMANCE"]).optional(),
  collaborators: z.array(z.string().max(80)).max(3).optional(),
  audioName: z.string().max(120).optional(),
  /** A track from Instagram's catalog. Reels only; see buildPostExtras. */
  audioId: z.string().max(120).optional(),
  audioVolume: z.number().int().min(0).max(100).optional(),
  videoVolume: z.number().int().min(0).max(100).optional(),
  shareToFeed: z.boolean().optional(),
  firstComment: z.string().max(2200).optional(),
  aiLabel: z.boolean().optional(),
  /** Also put this video on the account's story, as a second post. */
  alsoStory: z.boolean().optional(),
  /*
   * Long-form: a reel up to 15 minutes from the long-form screen. Allows a
   * file over the provider's 300MB cap, because the worker makes an
   * Instagram copy (see igLongform.ts), and sends the cover as a frame
   * offset when one was picked.
   */
  longform: z.boolean().optional(),
  /** Make the Instagram copy a centre 9:16 crop. Long-form only. */
  crop916: z.boolean().optional(),
  /** Instagram's own cover frame, overriding the shared cover. Long-form only. */
  thumbOffsetMs: z.number().int().min(0).max(15 * 60 * 1000).optional(),
  /** A Facebook Page id with location data, which is what Instagram's location takes. */
  locationId: z.string().regex(/^\d{1,30}$/, "location must be a numeric Facebook place id").optional(),
  /** People tagged in the reel, by username. Reels take usernames only. */
  userTags: z.array(z.string().max(80)).max(20).optional(),
});

/** Instagram refuses stories longer than this. */
export const INSTAGRAM_STORY_MAX_SECONDS = 60;

/**
 * How long a video may be and still be SENT as a reel.
 *
 * Three minutes, matching what Instagram's own app allows since January 2025,
 * because the Reels tab is where the reach is and a video should get the best
 * placement available to it.
 *
 * Whether Meta's API honours three minutes is genuinely unsettled. Every
 * public source says the Content Publishing API still caps a reel at 90
 * seconds, and one measurement on a real account agrees: a 106 second video
 * was sent twice as contentType "reels" and both times Instagram created the
 * container, left it at "awaiting-finalize", and never published it. Note the
 * shape of that failure. It was not refused; it was accepted and abandoned,
 * which is exactly why it went unnoticed for three days.
 *
 * So this is optimistic on purpose, and it is safe to be optimistic now for
 * one reason: confirmPublishing watches what the platform actually did. If the
 * reel stalls, the target fails visibly within the minute and the feed-post
 * fallback republishes it. The day Meta raises the API limit this starts
 * working with no change here.
 */
export const INSTAGRAM_REEL_MAX_SECONDS = 180;

/**
 * The length past which a reel is not even attempted.
 *
 * Above this the Reels tab is not on offer at any limit, so the first attempt
 * goes straight to a feed post rather than spending a failure to learn that.
 */
export const INSTAGRAM_REEL_ATTEMPT_CEILING = 180;

/**
 * The longest video Instagram will take through the provider: 15 minutes.
 *
 * There is no longer-video road. Zernio publishes a single video as a reel,
 * always ("A single video never publishes as a feed video: it becomes a
 * Reel", docs.zernio.com/platforms/instagram/posts), and caps reels at 15
 * minutes and 300MB. This used to be an hour on the belief that a long video
 * went out as a feed post; it never did.
 */
export const INSTAGRAM_VIDEO_MAX_SECONDS = 15 * 60;

/**
 * The largest file the publishing provider will take, per platform.
 *
 * Not the platform's own limit: Instagram's API accepts a reel up to 1GB, and
 * this 300MB is the provider's cap sitting in front of it. It is recorded here
 * because it is what a post actually hits, and it is the provider's number to
 * change, not ours.
 *
 * Only platforms whose limit is known appear. An absent platform is unchecked
 * rather than assumed generous: inventing a number here would refuse a video
 * that would have published fine, which is worse than the failure this guards
 * against. Add one when the provider states it.
 */
export const PLATFORM_MAX_UPLOAD_BYTES: Partial<Record<Platform, number>> = {
  instagram: 300 * 1024 * 1024,
  // "up to 5 GB" (docs.zernio.com/platforms/linkedin), J2.
  linkedin: 5 * 1024 * 1024 * 1024,
};

/**
 * Why this file cannot go to this platform, or null if it can.
 *
 * Checked when a post is scheduled rather than when it publishes. The two are
 * hours apart, and the provider only refuses at the second one: a 506MB export
 * was accepted into the queue, sat there until its slot, and then failed with
 * "Video file too large for Instagram Reels" long after the moment to re-cut it
 * had passed. Nothing about the size changes in between, so there is no reason
 * to wait to find out.
 *
 * The message names the measured size and the limit, because "too large" alone
 * does not tell an operator whether to trim two seconds or re-export.
 */
/** What an operator reads when a video breaks either Instagram limit. */
export const INSTAGRAM_VIDEO_LIMIT_MESSAGE = "Instagram videos can be up to 15 minutes and 300 MB.";

/**
 * Why this video cannot go to Instagram, or null if it can.
 *
 * One sentence for both limits, then the measurement that broke it, so the
 * schedule screen and the API refuse in the same words. Unknown values pass:
 * an unmeasured video is not refused on a guess.
 */
export function instagramVideoError(durationSec: number | null | undefined, bytes?: number | null): string | null {
  const max = PLATFORM_MAX_UPLOAD_BYTES.instagram!;
  if (durationSec != null && durationSec > INSTAGRAM_VIDEO_MAX_SECONDS) {
    // Rounded up, so 900.4 seconds reads 15:01 rather than a limit it broke.
    const t = Math.ceil(durationSec);
    return `${INSTAGRAM_VIDEO_LIMIT_MESSAGE} This one is ${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}. Trim it, or untick Instagram.`;
  }
  if (bytes != null && bytes > max) {
    return `${INSTAGRAM_VIDEO_LIMIT_MESSAGE} This one is ${Math.round(bytes / (1024 * 1024))} MB. Re-export it at a lower bitrate, or untick Instagram.`;
  }
  return null;
}

export function uploadSizeError(platform: Platform, bytes: number): string | null {
  const max = PLATFORM_MAX_UPLOAD_BYTES[platform];
  if (max === undefined || bytes <= max) return null;
  const mb = (n: number) => `${Math.round(n / (1024 * 1024))}MB`;
  return (
    `this video is ${mb(bytes)} and ${platform} takes ${mb(max)}. ` +
    `Re-export it at a lower bitrate and schedule it again.`
  );
}

/** TikTok's privacy levels, as its creator info API names them. */
export const TIKTOK_PRIVACY_LEVELS = [
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
] as const;

export const tiktokOptionsSchema = z.object({
  /**
   * Let TikTok attach a recommended track to a photo carousel. TikTok picks
   * the song; no API anywhere allows choosing one from their library, so a
   * toggle is the whole of what can honestly be offered.
   */
  autoAddMusic: z.boolean().optional(),
  /** Deliver to the creator's TikTok inbox instead of publishing. */
  draft: z.boolean().optional(),
  /**
   * Who sees it. TikTok's values; the account's creator info decides which
   * it allows, and Business-app accounts publish videos public only.
   */
  privacyLevel: z.enum(TIKTOK_PRIVACY_LEVELS).optional(),
  allowComment: z.boolean().optional(),
  /** Video posts only. */
  allowDuet: z.boolean().optional(),
  /** Video posts only. */
  allowStitch: z.boolean().optional(),
});

export const youtubeOptionsSchema = z.object({
  visibility: z.enum(["public", "unlisted", "private"]).optional(),
  madeForKids: z.boolean().optional(),
  firstComment: z.string().max(10_000).optional(),
  categoryId: z.string().max(10).optional(),
  playlistId: z.string().max(60).optional(),
  aiLabel: z.boolean().optional(),
  /*
   * The long-form wizard's fields. The first two override what the route
   * would otherwise derive from the asset's draft copy, because the wizard
   * puts a real editor in front of the operator and what they typed there is
   * the truth. The rest cannot ride Zernio at all; they are stored on the
   * target and applied by the enrichment job through the channel owner's own
   * OAuth after the publish confirms (docs/longform-capability-map.md).
   */
  title: z.string().min(1).max(100).optional(),
  description: z.string().max(5000).optional(),
  /**
   * YouTube counts the pool as the tags joined with commas, capped at 500.
   * Enforced here rather than only in the wizard so a raw request cannot
   * store a set the platform will refuse at apply time.
   */
  tags: z
    .array(z.string().min(1).max(100))
    .max(60)
    .refine((t) => t.join(",").length <= 500, {
      message: "tags exceed YouTube's 500-character pool",
    })
    .optional(),
  license: z.enum(["standard", "creativeCommon"]).optional(),
  embeddable: z.boolean().optional(),
  /** ISO date (YYYY-MM-DD). The API takes a datetime; the day is what matters. */
  recordingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** BCP-47 tag for the video's spoken language, e.g. "en" or "es-419". */
  defaultLanguage: z.string().max(12).optional(),
  paidPromotion: z.boolean().optional(),
  /**
   * What the operator chose that no API can execute: comment settings, end
   * screens, fundraisers, members-only and the rest. Compiled by the wizard
   * into human sentences and shown on the published post beside the Studio
   * deep link, because recording a choice and silently not acting on it is
   * worse than not offering the choice.
   */
  studioTasks: z.array(z.string().min(1).max(200)).max(30).optional(),
  /**
   * The ad-suitability self-rating, answered in the wizard.
   *
   * Google offers no API to submit this, so it exists for two honest jobs:
   * it gates the wizard's own Schedule button (rate before you publish, the
   * discipline Studio enforces), and it prints on the finish-in-Studio card
   * so a monetized channel can carry the same answers over in one look.
   */
  selfCert: z
    .object({
      rating: z.enum(["safe", "limited"]),
      /** The category keys the operator flagged; empty means none apply. */
      flags: z.array(z.string().min(1).max(40)).max(20),
    })
    .optional(),
  /**
   * A subtitle track, uploaded to our storage at schedule time and laid onto
   * the video through captions.insert once the publish confirms. The key
   * points inside STORAGE_DIR; the language is BCP-47 and doubles as the
   * track's display name via the wizard's language list.
   */
  captions: z
    .object({
      key: z.string().min(1).max(300),
      language: z.string().min(1).max(12),
      name: z.string().max(60).optional(),
    })
    .optional(),
});

export const schedulePostSchema = z.object({
  /**
   * Exactly the platforms chosen, each once.
   *
   * One target is created per entry, so a repeated platform would publish the
   * same video to that account twice. The checkboxes cannot produce it, but a
   * request can, and a double post on a client's channel is not recoverable
   * by deleting a row here.
   */
  platforms: z
    .array(platformSchema)
    .min(1)
    .transform((list) => [...new Set(list)]),
  /**
   * The exact accounts chosen, when the picker knows them. Platforms alone
   * cannot say WHICH Facebook when a client has two pages, and the server
   * picking the first one is how the second page becomes unreachable. Each id
   * once, same double-post reasoning as platforms. Optional so older callers
   * and saved automations keep working; absent means one target per platform,
   * resolved server-side as before.
   */
  accountIds: z
    .array(z.string().min(1))
    .min(1)
    .transform((list) => [...new Set(list)])
    .optional(),
  scheduledAt: z.string().datetime({ offset: true }),
  caption: z.string().max(4000).optional(),
  /** False skips the client's caption block (and keyword line) for this post. */
  captionBlock: z.boolean().optional(),
  /** The Trello card title, when known, so keyword lines can match it. */
  cardName: z.string().max(500).optional(),
  hashtags: z.array(z.string().max(60)).max(20).optional(),
  instagram: instagramOptionsSchema.optional(),
  youtube: youtubeOptionsSchema.optional(),
  tiktok: tiktokOptionsSchema.optional(),
  /**
   * LinkedIn's own caption box (L3, Torerone only): posted exactly as typed,
   * no caption block added. `slug` is the landing page slug the box's link was
   * filled with before the calendar video existed; the page is made under it
   * (or the link moved to the slug the page got).
   */
  linkedin: z
    .object({
      caption: z.string().max(3000),
      slug: z.string().max(80).optional(),
    })
    .optional(),
  /**
   * The scheduler (person or bot) confirms it checked the client's SOP.
   * Optional: without it the schedule still goes through, with a reminder.
   */
  sopAcknowledged: z.boolean().optional(),
  /** The saved idea this post was made from, if any. Ignored when it is not this client's. */
  ideaId: z.string().max(40).optional(),
});
export type SchedulePostInput = z.infer<typeof schedulePostSchema>;

export const updateWorkflowSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  sourcePlatform: platformSchema.optional(),
  destinations: z.array(platformSchema).min(1).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateWorkflowInput = z.infer<typeof updateWorkflowSchema>;

/**
 * An inline button on an auto-DM. Meta renders at most three.
 *
 * `url` is the whole point of a comment-to-DM campaign: someone comments the
 * keyword and gets the link. `postback` fires a payload back at the webhook
 * instead, and `phone` is Facebook only because Instagram refuses it.
 */
export const dmButtonSchema = z
  .object({
    type: z.enum(["url", "postback", "phone"]),
    /** Meta truncates past 20; refusing is better than shipping a clipped label. */
    title: z.string().min(1).max(20),
    url: z.string().url().optional(),
    payload: z.string().max(1000).optional(),
    phone: z.string().max(40).optional(),
  })
  .refine((b) => b.type !== "url" || !!b.url, { message: "a url button needs a url" })
  .refine((b) => b.type !== "postback" || !!b.payload, {
    message: "a postback button needs a payload",
  })
  .refine((b) => b.type !== "phone" || !!b.phone, { message: "a phone button needs a number" });

/**
 * A comment-to-DM campaign.
 *
 * Instagram and Facebook only: Meta is the only platform exposing both the
 * comment webhook and the DM send, so a campaign on any other account has
 * nothing to listen to. The route refuses those rather than creating something
 * that can never fire.
 */
export const dmCampaignSchema = z.object({
  /** Our SocialAccount id; the route resolves the provider's. */
  accountId: z.string().min(1),
  name: z.string().min(1).max(120),
  /** What the commenter receives. Meta's own ceiling is 1000 characters. */
  dmMessage: z.string().min(1).max(1000),
  /**
   * At least one. Zernio rejects an empty list on an active automation, and
   * a campaign with no keyword would answer every comment on the account.
   */
  keywords: z.array(z.string().min(1).max(60)).min(1).max(20),
  matchMode: z.enum(["exact", "contains", "word"]).optional(),
  excludeKeywords: z.array(z.string().min(1).max(60)).max(20).optional(),
  /** The platform's own media id, to scope the campaign to one video. */
  platformPostId: z.string().max(120).optional(),
  postTitle: z.string().max(200).optional(),
  buttons: z.array(dmButtonSchema).max(3).optional(),
  /** A public reply left on the comment itself, alongside the DM. */
  commentReply: z.string().max(2200).optional(),
  /** Also answer people who DM the keyword rather than commenting it. */
  alsoMatchInDms: z.boolean().optional(),
  /** Wraps links so clicks are counted. On unless turned off. */
  linkTracking: z.boolean().optional(),
});
export type DmCampaignInput = z.infer<typeof dmCampaignSchema>;

/**
 * A partial edit. accountId is absent because moving a campaign to a different
 * account is not an edit: its counters belong to the account it ran on, and
 * carrying them across would restate one account's results as another's.
 */
export const updateDmCampaignSchema = dmCampaignSchema
  .partial()
  .omit({ accountId: true })
  .extend({ isActive: z.boolean().optional() });
export type UpdateDmCampaignInput = z.infer<typeof updateDmCampaignSchema>;

/**
 * A manual reply in a DM thread.
 *
 * Short by Meta's own limit, and required rather than optional: an empty
 * message would be a request to send nothing to a real person's inbox.
 */
export const inboxReplySchema = z.object({
  accountId: z.string().min(1),
  message: z.string().min(1).max(1000),
});
export type InboxReplyInput = z.infer<typeof inboxReplySchema>;
