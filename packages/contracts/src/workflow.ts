import { z } from "zod";

/** The three platforms the workflow set covers. */
export const WorkflowPlatformSchema = z.enum(["youtube", "instagram", "tiktok"]);
export type WorkflowPlatform = z.infer<typeof WorkflowPlatformSchema>;

// ---- W3 upload queue ----

export const QueuePrioritySchema = z.enum(["rush", "normal"]);
export const QueueStateSchema = z.enum(["queued", "uploading", "done", "failed"]);
export const QueueItemSchema = z.object({
  id: z.string().min(1),
  draftId: z.string().min(1),
  priority: QueuePrioritySchema,
  position: z.number().int().nonnegative(),
  state: QueueStateSchema,
});
export type QueueItem = z.infer<typeof QueueItemSchema>;

/** PATCH /queue/reorder: the full new order, first id uploads first. */
export const QueueReorderRequestSchema = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, "ids must be unique"),
});
export const QueueResponseSchema = z.object({ items: z.array(QueueItemSchema) });
/** PATCH /queue/:id/priority: the operator (or Polly) marks a video Client rush, or back to normal. */
export const QueuePriorityRequestSchema = z.object({ priority: QueuePrioritySchema });
