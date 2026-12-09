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
