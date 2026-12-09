import assert from "node:assert/strict";
import type { z } from "zod";
import {
  BotIdentitySchema,
  DEFAULT_REPORT_JOB_CONFIG,
  ENDPOINTS,
  MergedInsightSchema,
  POLLY,
  QueueItemSchema,
  QueueReorderRequestSchema,
  ReportJobConfigSchema,
} from "./index";

// Compile-time: inferred types line up with the spec shapes.
type Eq<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _t3: Eq<z.infer<typeof QueueItemSchema>["priority"], "rush" | "normal"> = true;
void [_t3];

// Queue.
assert.equal(QueueItemSchema.safeParse({ id: "q", draftId: "d1", priority: "urgent", position: 0, state: "queued" }).success, false);
assert.equal(QueueReorderRequestSchema.safeParse({ ids: ["a", "a"] }).success, false);
assert.ok(QueueReorderRequestSchema.parse({ ids: ["b", "a"] }));

// Ideas: report job is OFF by default, runs on the 1st, fixed sender.
assert.equal(DEFAULT_REPORT_JOB_CONFIG.killSwitch, false);
assert.ok(ReportJobConfigSchema.parse(DEFAULT_REPORT_JOB_CONFIG));
assert.equal(ReportJobConfigSchema.safeParse({ ...DEFAULT_REPORT_JOB_CONFIG, runDay: 15 }).success, false);
assert.equal(ReportJobConfigSchema.safeParse({ ...DEFAULT_REPORT_JOB_CONFIG, sender: "other@x.com" }).success, false);
assert.equal(
  MergedInsightSchema.safeParse({ dedupeKey: "p|views|d", metric: "views", value: 1, sources: ["zernio"], chosenSource: "youtube" }).success,
  false,
);

// Permissions: Polly is full access, other bots default to none.
assert.equal(POLLY.fullAccess, true);
assert.equal(BotIdentitySchema.parse({ name: "x" }).fullAccess, false);

// Every endpoint path is unique per method and starts with "/".
const keys = Object.values(ENDPOINTS).map((e) => `${e.method} ${e.path}`);
assert.equal(new Set(keys).size, keys.length);
assert.ok(keys.every((k) => k.split(" ")[1]!.startsWith("/")));

console.log(`contracts.check: ok (${keys.length} endpoints)`);
