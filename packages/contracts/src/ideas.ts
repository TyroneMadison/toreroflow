import { z } from "zod";
import { WorkflowPlatformSchema } from "./workflow";

const id = z.string().min(1);
const iso = z.string().datetime();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "YYYY-MM");

// ---- Monthly client report ----

export const MonthlyReportSchema = z.object({
  id,
  brandId: id,
  month,
  views: z.number().int().nonnegative(),
  followersGained: z.number().int(),
  posts: z.number().int().nonnegative(),
  topPostId: z.string().nullable(),
  nextMonthPlan: z.array(z.string()),
  /** Set once Confirm and send went through. */
  sentAt: iso.nullable(),
});
export type MonthlyReport = z.infer<typeof MonthlyReportSchema>;

export const REPORT_SENDER = "Toreronee@gmail.com";

export const ReportJobConfigSchema = z.object({
  /** Day of month the job runs. Always the 1st. */
  runDay: z.literal(1),
  sender: z.literal(REPORT_SENDER),
  /** Every client profile email, resolved at run time, never stored here. */
  recipients: z.literal("all_client_profile_emails"),
  /** true = job sends. Default false, OFF until Tyrone says yes. */
  killSwitch: z.boolean(),
});
export type ReportJobConfig = z.infer<typeof ReportJobConfigSchema>;
export const DEFAULT_REPORT_JOB_CONFIG: ReportJobConfig = {
  runDay: 1,
  sender: REPORT_SENDER,
  recipients: "all_client_profile_emails",
  killSwitch: false,
};

// ---- Merged insights ----

export const InsightSourceSchema = z.enum(["zernio", "instagram", "youtube", "tiktok", "toreroflow"]);
export const MergedInsightSchema = z.object({
  /** postId + metric + day: two sources reporting the same number collapse to one. */
  dedupeKey: z.string().min(1),
  metric: z.string().min(1),
  value: z.number(),
  sources: z.array(InsightSourceSchema).min(1),
  chosenSource: InsightSourceSchema,
  /** Which platform the number is for, or "total" for the sum across them. */
  platform: z.string().optional(),
  /** YYYY-MM-DD the chosen number was measured on. */
  day: z.string().optional(),
}).refine((m) => m.sources.includes(m.chosenSource), "chosenSource must be one of sources");
export type MergedInsight = z.infer<typeof MergedInsightSchema>;
/** A source that could not answer, and why (e.g. Zernio without the Analytics add-on). */
export const InsightUnavailableSchema = z.object({ source: InsightSourceSchema, reason: z.string() });
export const InsightsResponseSchema = z.object({
  insights: z.array(MergedInsightSchema),
  unavailable: z.array(InsightUnavailableSchema).default([]),
});

// ---- Brand kit ----

export const BrandKitSchema = z.object({
  brandId: id,
  /** Google Fonts family names, e.g. "Inter", "Bebas Neue". */
  fonts: z.array(z.object({ family: z.string().min(1), weights: z.array(z.number().int()).default([400]) })),
  colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)),
  logoAssetId: z.string().nullable(),
  voiceNotes: z.string().default(""),
});
export type BrandKit = z.infer<typeof BrandKitSchema>;

// ---- Sunra carousel: quote first, spend only after approval ----

/**
 * Fallback Sunra credits per image, as observed on the account, used only
 * while no Sunra catalog (list_models / estimate_cost) is wired on the server.
 * ponytail: hard-coded observed prices, the wired catalog replaces them.
 */
export const SUNRA_CREDITS_PER_IMAGE = { "nano-banana-2": 7, "nano-banana-pro": 14 } as const;
/** Slide size per platform: Instagram portrait 4:5, TikTok photo mode 9:16. */
export const SUNRA_SLIDE_SIZE = {
  instagram: { width: 1080, height: 1350, aspectRatio: "4:5" },
  tiktok: { width: 1080, height: 1920, aspectRatio: "9:16" },
} as const;

/** One Sunra image model. Empty lists mean Sunra did not say (not checked). */
export const SunraImageModelSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  provider: z.string(),
  /** Sunra estimate_cost for one image, in credits. */
  creditsPerImage: z.number().positive(),
  supportedAspectRatios: z.array(z.string()),
  supportedSizes: z.array(z.string()),
  supportedResolutions: z.array(z.string()),
  maxRefImages: z.number().int().min(0),
});
export type SunraImageModel = z.infer<typeof SunraImageModelSchema>;
/** GET /carousels/sunra/models: every image model Sunra offers, cached. */
export const SunraModelsResponseSchema = z.object({ models: z.array(SunraImageModelSchema) });
export type SunraModelsResponse = z.infer<typeof SunraModelsResponseSchema>;

const modelId = z.string().trim().min(1).max(200);

/** POST /sunra/carousel/quote. modelId must be one of GET /carousels/sunra/models. */
export const SunraCarouselRequestSchema = z.object({
  brandId: id,
  /** Instagram takes up to 10 slides; TikTok photo posts up to 20 here. */
  slides: z.number().int().min(1).max(20).default(5),
  /** What the user typed: the whole carousel, every slide is built from it. */
  prompt: z.string().trim().min(1).max(4000),
  platform: z.enum(["instagram", "tiktok"]).default("instagram"),
  modelId: modelId.default("nano-banana-2"),
});
export type SunraCarouselRequest = z.input<typeof SunraCarouselRequestSchema>;
export const SunraCarouselQuoteSchema = z.object({
  quoteId: id,
  modelId: z.string(),
  slides: z.number().int().positive(),
  creditsPerImage: z.number().positive(),
  /** slides x creditsPerImage, rounded up: the most this carousel can spend. */
  credits: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  aspectRatio: z.enum(["4:5", "9:16"]),
  /** Always true: nothing is spent until a human approves this quote. */
  requiresApproval: z.literal(true),
  expiresAt: iso,
});
export type SunraCarouselQuote = z.infer<typeof SunraCarouselQuoteSchema>;
/** POST /sunra/carousel/:quoteId/generate. approved must be the literal true; modelId must match the quote and still be offered. */
export const SunraGenerateRequestSchema = z.object({ approved: z.literal(true), modelId });
export type SunraGenerateRequest = z.infer<typeof SunraGenerateRequestSchema>;
export const SunraGenerateResultSchema = z.object({
  quoteId: id,
  modelId: z.string(),
  status: z.enum(["generating", "done", "failed"]),
  slideUrls: z.array(z.string()),
  error: z.string().optional(),
});
export type SunraGenerateResult = z.infer<typeof SunraGenerateResultSchema>;
/** Generation as a whole. Off by default: quotes still work, generate answers 403. */
export const SunraSettingsSchema = z.object({ generationEnabled: z.boolean() });
/** GET /sunra/settings: the switch, plus whether this server has a Sunra generator wired. */
export const SunraStatusSchema = SunraSettingsSchema.extend({ connected: z.boolean() });

// ---- Failed post retry (always manual) ----

export const FailedPostRetrySchema = z.object({
  postTargetId: id,
  platform: WorkflowPlatformSchema,
  error: z.string(),
  reason: z.string(),
  action: z.enum(["retry", "reconnect"]),
});
/** GET /failed-posts: the alert banner count and the list behind it. */
export const FailedPostListSchema = z.object({
  count: z.number().int().nonnegative(),
  items: z.array(
    FailedPostRetrySchema.extend({
      brandId: id,
      /** What to do about it, in the operator's words. */
      advice: z.string(),
      scheduledAt: iso.nullable(),
    }),
  ),
});
export const FailedPostRetryResultSchema = z.object({
  /** "already_live" means the post was found live and nothing was re-uploaded. */
  outcome: z.enum(["queued", "already_live", "needs_reconnect"]),
});

/** POST /failed-posts/dismiss: hides failure notices; never deletes the post. */
export const FailedPostDismissSchema = z
  .object({
    postTargetIds: z.array(id).min(1).max(500).optional(),
    all: z.literal(true).optional(),
    brandId: id.optional(),
  })
  .refine((b) => Boolean(b.all) !== Boolean(b.postTargetIds), "send postTargetIds or all: true, not both");
export const FailedPostDismissResultSchema = z.object({ dismissed: z.number().int().nonnegative() });

// ---- Asset library ----

export const AssetSchema = z.object({
  id,
  /** Null means shared across every brand. */
  brandId: z.string().nullable(),
  type: z.enum(["logo", "video", "template", "audio", "image"]),
  name: z.string().min(1),
  url: z.string(),
  createdAt: iso,
});
export type Asset = z.infer<typeof AssetSchema>;
export const AssetListSchema = z.object({ assets: z.array(AssetSchema) });
/**
 * GET /assets filters. brandId set: what that brand can see (its own plus
 * shared). sharing "shared" or "brand" narrows to one side.
 */
export const AssetQuerySchema = z.object({
  brandId: z.string().min(1).optional(),
  type: AssetSchema.shape.type.optional(),
  sharing: z.enum(["shared", "brand", "all"]).default("all"),
});

// ---- Repurpose (placeholder, built last) ----

export const RepurposeJobSchema = z.object({
  id,
  sourceVideoId: id,
  step: z.enum(["transcribe", "find_moments", "cut", "captions", "thumbnails", "review", "done"]),
  state: z.enum(["queued", "running", "failed", "done"]),
});
export type RepurposeJob = z.infer<typeof RepurposeJobSchema>;
