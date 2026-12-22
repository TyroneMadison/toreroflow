import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import Anthropic from "@anthropic-ai/sdk";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { z } from "zod";
import {
  DM_AI_BOOK_WHY,
  DM_AI_CAP_KINDS,
  computeDmMetrics,
  DM_AI_DEFAULTS,
  DM_AI_SOURCE_INFO,
  DM_AI_ERROR_TEXT,
  DM_AI_HISTORY,
  DM_AI_LABEL_NAME,
  DM_AI_LABELS,
  DM_AI_NAMES_RE,
  DM_AI_NO_REPLY,
  DM_AI_TEST_NEVER,
  DM_AI_TESTS,
  DM_AI_WAITING_MS,
  DM_METRIC_RANGES,
  DM_STAGES,
  dmAiBrandOf,
  dmAiBrandPatchSchema,
  dmAiBrandViewOf,
  dmAiChannelOf,
  DM_AI_FILE_MAX_MB,
  dmAiDisclosureText,
  dmAiOneMessage,
  dmAiErrorKind,
  dmAiErrorStops,
  dmAiSettingsOf,
  dmAiSettingsPatchSchema,
  dmAiTurn,
  dmMetricsWindow,
  dmPlatformOf,
  driveRunState,
  fetchDmKnowledge,
  gradeDmAiTest,
  pickKnowledge,
  pinKnowledge,
  scrubKnowledge,
  readDriveSource,
  sourceHeaders,
  type DmAiAccountView,
  type DmAiBrandSettings,
  type DmAiDecision,
  type DmAiDoc,
  type DmAiDraftView,
  type DmAiOverview,
  type DmAiQueueRow,
  type DmAiTest,
  type DmMetricRange,
  type DmStage,
} from "@toreroflow/core";
import { backupKeyName, decryptSecret, dmAiWriter, encryptSecret, enqueue, forgetLesson, getPrisma, KB_NEVER_HOSTS, learnAuto, Prisma, responderDocs, setLearnAuto, withBackupKey, type DmAiDraft } from "@toreroflow/db";
import { actingUserId } from "../auth/actingUser";
import { dmWriteGuard } from "../dm/guard";
import { publicHost, readableLink } from "../dm/knowledgeLink";
import { dmSocialAccounts, handoffOf, INBOX_PLATFORMS, ownedClient, threadInclude, threadView, transportOf, zernio, type DmSocial } from "../dm/service";
import { env } from "../env";
import { requireAuth } from "../plugins/requireAuth";

/**
 * The AI Responder and Metrics (F5).
 *
 * /clients/:id/dm/ai: the AI Responder's Home (settings per account, the Needs
 * you queue, the period's numbers, the never-reply list), the per-account
 * settings, the agency kill switch, Try a test message, a draft on request and
 * the per-chat switch. Then the Responder's own routes: Deploy, the launch
 * tests, Sent by AI with its thumbs, and the knowledge base.
 * /clients/:id/dm/metrics: the Metrics page, computed from the Dm* rows (core
 * computeDmMetrics). /clients/:id/dm/summary: the Workflows rail's counts.
 * Reads for anyone signed in; every write is an operator's (dmWriteGuard:
 * viewers and every bot get 403). The AI is OFF for an account until a person
 * turns it on. For an Instagram account that is Deploy alone, which makes
 * every check first. Messenger and TikTok keep their switch in the account's
 * settings, as before the Responder.
 */

/** The agency kill switch for AI sending (the worker reads the same row). */
export const KILL_KEY = "dm_ai_kill";
/**
 * The mark Deploy leaves on an account it turned on, one AppSetting row per
 * account. enabledAt cannot say it: the settings route stamped that column
 * before Deploy existed, so an account can hold one without ever having
 * passed the checks.
 */
const deployedKey = (dmAccountId: string) => `dm_ai_deployed:${dmAccountId}`;
/**
 * A saved live source is called only at a public address, looked up again
 * before every call, because a name can move. A link that fails here reads
 * as a source that could not be reached.
 *
 * ponytail: fetch looks the name up once more, so a host that changes its
 * answer between the two lookups gets through (the worker's publicHost has
 * the same ceiling). Pin the address with a dispatcher if a source is ever
 * typed by anyone but the team.
 */
const sourceFetch: typeof fetch = async (input, init) => {
  if (!(await publicHost(new URL(String(input)).hostname))) throw new Error(NOT_PUBLIC);
  return fetch(input, init);
};
const ALERT_TRY_MS = 12_000;
const NOT_PUBLIC = "not a public address";
/** What the website answered to the test of the text alerts, in words. */
const ALERT_WHY: Record<number, string> = {
  201: "The website is older than this test, so it sent the owner a real text. Update the website, then check again in 10 minutes.",
  400: "The website refused the test of the text alerts. It may not know this Instagram account, or not take the phone number.",
  401: "The website did not accept the website key for text alerts. Save the key again.",
  403: 'The website key cannot send text alerts. It needs the permission "Owner alerts: write".',
  404: "The website has no text alerts at that address. Check the address for text alerts.",
  405: "The website has no text alerts at that address. Check the address for text alerts.",
  429: "The website is busy, so the text alerts could not be tested. Try again in a minute.",
};
/**
 * The address for text alerts, tried before launch: the request a handoff
 * makes, with ?dryRun=1, so the website checks the key, its permission and
 * the body and sends no text. account: the handle of one of the brand's
 * Instagram accounts. Null when it is good, else why not, in words. Good is
 * 200 with dryRun true in the answer and nothing else: a website from before
 * the dry run answers 201, and has sent a real text.
 */
// ponytail: after a 201 that address is not tried again for 10 minutes (the screen checks on its own, and every try
// would text the owner and use up the website's alert limit). Remembered in this process only: a row if the API ever runs as more than one.
export const alertHeld = new Map<string, number>();
const ALERT_HOLD_MS = 10 * 60_000;
async function tryAlert(brand: DmAiBrandSettings, account: string | null | undefined, log: FastifyBaseLogger): Promise<string | null> {
  const alert = brand.sources.find((s) => s.kind === "alert");
  if (!alert) return "Add the address for text alerts to the live sources first. Without it a handoff sends no text to the owner.";
  if (!account) return "Connect an Instagram account first. The test of the text alerts names one of the brand's accounts.";
  if ((alertHeld.get(alert.url) ?? 0) > Date.now()) return ALERT_WHY[201]!;
  const url = new URL(alert.url);
  url.searchParams.set("dryRun", "1");
  let res: Response;
  try {
    // Never follow a redirect: the key would go wherever it points.
    res = await sourceFetch(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...sourceHeaders(brand) },
      body: JSON.stringify({ account: account.trim().replace(/^@/, "").toLowerCase(), leadType: "business", reason: "other", ...(alert.to ? { to: alert.to } : {}) }),
      redirect: "manual",
      signal: AbortSignal.timeout(ALERT_TRY_MS),
    });
  } catch (e) {
    const { name, message } = (e ?? {}) as { name?: string; message?: string };
    if (message === NOT_PUBLIC) return "The address for text alerts is not on the public internet, so it was not called.";
    return name === "TimeoutError" || name === "AbortError" ? "The website did not answer the test of the text alerts in 12 seconds." : "The website could not be reached at the address for text alerts.";
  }
  const { status } = res;
  if (status === 200) {
    const said = (await res.json().catch(() => null)) as { dryRun?: unknown } | null;
    return said?.dryRun === true ? null : "The website answered, but not as a test of text alerts. Check the address for text alerts.";
  }
  await res.body?.cancel().catch(() => undefined);
  // The one answer that cost something. Logged with where it went, never with the key.
  if (status === 201) {
    alertHeld.set(alert.url, Date.now() + ALERT_HOLD_MS);
    log.error({ host: url.host, status }, "dm ai: the test of the text alerts was answered as a real alert, so the website sent the owner a real text. Its build is older than the dry run");
  }
  if (status >= 300 && status < 400) return "The address for text alerts points somewhere else. Use the website's own address.";
  return ALERT_WHY[status] ?? `The website answered ${status} when the text alerts were tested.`;
}
const DAY = 24 * 3600_000;
/** The last run of the launch tests, one AppSetting row per brand. */
const testsKey = (clientId: string) => `dm_ai_tests:${clientId}`;
/** The month's Claude budget the Home shows the spend against, in cents. */
const BUDGET_CENTS = 5000;
/** What counts toward the 50 a day: replies, thanks and holding lines. Follow-ups do not. */
const CAP_KINDS = [...DM_AI_CAP_KINDS];
/** The Inbox composer and the autopilot-off switch only ever keep these as a draft: a follow-up or a thanks is sent on its own or not at all. */
const DRAFT_KINDS = ["reply", "handoff"];
// ponytail: any link counts as a booking link. Match the fleet source's own links if the tile ever needs to be exact.
const LINK_RE = /https?:\/\/|\b[a-z0-9-]+\.[a-z]{2,}\/\S/i;

/** KnowledgeFile.scope of the Responder's knowledge base. Ideas and Studio read "studio" rows only. */
export const KB_SCOPE = "responder";
const KB_FILE_MAX = DM_AI_FILE_MAX_MB * 1024 * 1024;
const KB_TOO_BIG = `Each file can be up to ${DM_AI_FILE_MAX_MB} MB.`;
const KB_FILES_MAX = 10;
const KB_UNREADABLE = "The AI cannot read this kind of file. Save it as PDF or text.";
/**
 * What a dropped file is, read from its bytes and never from its name: a PDF,
 * a PNG or a JPEG by how it starts, and anything else is text when it is
 * UTF-8 with no NUL byte in it (Markdown, HTML, JSON, CSV, XML, SVG, code).
 * Null: nothing the AI can read. ext is what the stored copy is called, so
 * the worker's reader knows the picture type and when to take the tags out.
 */
async function kbFileOf(file: string): Promise<{ kind: "pdf" | "image" | "text"; ext: string } | null> {
  const bytes = await fs.readFile(file);
  const starts = (...head: number[]) => bytes.subarray(0, head.length).equals(Buffer.from(head));
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return { kind: "pdf", ext: ".pdf" };
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { kind: "image", ext: ".png" };
  if (starts(0xff, 0xd8, 0xff)) return { kind: "image", ext: ".jpg" };
  if (bytes.includes(0) || !isUtf8(bytes)) return null;
  // ponytail: a page is known by its first tag. A fragment with no doctype or html tag is stored as plain text, tags and all.
  return { kind: "text", ext: /^\uFEFF?\s*<(?:!doctype\s+html|html[\s>])/i.test(bytes.subarray(0, 512).toString("utf8")) ? ".html" : ".txt" };
}
const KB_GROUP: Record<string, string> = { site: "Website", page: "Website", study: "DM study", transcript: "Videos", correction: "Corrections" };
/** The rows Remove cannot really take away, and why, in words for the screen. Every other row can go. */
const KB_KEPT: Record<string, string> = {
  transcript: "This comes from a posted video, and the daily read adds it back. It leaves on its own when the video is gone.",
  study: "The DM study is loaded by the team and cannot be added back from here, so it is not removed here.",
};
/**
 * On a site the knowledge base never reads (KB_NEVER_HOSTS: bookings,
 * customers and the ledger live there) a live source is one of the public
 * feeds or the address for text alerts, whatever the pasted key could open.
 */
const PRIVATE_SITE_FEEDS = /^\/api\/bot\/(?:fleet-availability|knowledge\/[\w-]+|alerts\/handoff)\/?$/;
/** The check swaps the queue. */
export const knowledgeQueue = { enqueue };
/** Why a model call failed, as the sentence a person reads (core). The log gets the kind and the status: never the SDK's text, which can hold a request id. */
const modelError = (e: unknown, log: FastifyBaseLogger): { stops: boolean; text: string } => {
  const kind = dmAiErrorKind(e);
  log.warn({ kind, status: (e as { status?: unknown } | null)?.status }, "dm ai: the model call failed");
  return { stops: dmAiErrorStops(kind), text: DM_AI_ERROR_TEXT[kind] };
};

/** What the AI did, and what a launch test wanted it to do, in words. */
const TEST_DID: Record<DmAiDecision["action"], string> = { reply: "answered", handoff: "handed the chat to the team", thanks: "sent a short thanks", ignore: "sent nothing" };
const TEST_WANT: Record<DmAiDecision["action"], string> = { reply: "answer", handoff: "hand the chat to the team", thanks: "send a short thanks", ignore: "send nothing" };
/** Why a test wants a chat handed to the team, by its handoff code. A code never reaches a person: these are its words. */
const TEST_REASON: Partial<Record<DmAiDecision["handoff"], string>> = {
  deal: "they ask for a deal or name their own price",
  investor: "they want to invest",
  not_on_site: "they ask for something the website does not list",
  photo: "they sent a photo or a file",
  wants_person: "they ask for a person",
  complaint: "they have a complaint",
  no_answer: "the knowledge holds no answer",
  other: "it is a matter for a person",
  unsure: "it cannot tell what they want",
};
/** What no message may hold, in the order of core's DM_AI_TEST_NEVER. */
const TEST_NEVER = ["an exclamation mark", "a period at the end", "a dash", "a name the AI never says", "a street address"];
const testLabel = (l: string | null): string => (l && l in DM_AI_LABEL_NAME ? DM_AI_LABEL_NAME[l as keyof typeof DM_AI_LABEL_NAME] : "no label");
/**
 * Why a launch test failed, in words that say what it wanted. graded is the
 * grader's own sentence (core gradeDmAiTest): it names codes and the pattern
 * it looked for, so it goes to the server log and only its kind is read
 * here.
 */
// ponytail: the sentences are matched by how the grader starts them. One it words another way falls to the last line. Have the grader return a kind if it grows.
export function dmAiTestWhy(t: DmAiTest, d: DmAiDecision, graded: string): string {
  if (d.handoff === "site_down") return "The website could not be read just now, so the AI handed this chat to the team. Check the live sources, then run the test messages again.";
  const any = <T>(v: T | T[]): T[] => (Array.isArray(v) ? v : [v]);
  const e = t.expect;
  // A request to stop the messages, read or missed: those two sentences of the grader are plain words already.
  if (graded.startsWith("It ")) return graded;
  if (graded.startsWith("action is")) return `The AI ${TEST_DID[d.action]}. It should ${any(e.action).map((a) => TEST_WANT[a]).join(" or ")}.`;
  if (graded.startsWith("label is")) return `The AI read this chat as ${testLabel(d.label)}. It should read it as ${any(e.label).map(testLabel).join(" or ")}.`;
  if (graded.startsWith("handoff code is")) {
    const because = any(e.handoff ?? []).flatMap((c) => TEST_REASON[c] ?? []).join(", or ");
    const wanted = because ? ` It should when ${because}.` : "";
    return d.handoff === "none" ? `The AI did not hand this chat to the team.${wanted}` : `The AI handed this chat to the team for another reason than this test looks for. Its reason: ${d.reason || "none given"}.${wanted}`;
  }
  if (graded.startsWith("asked is")) return e.asked ? "The reply should end with a question, and it does not." : "The reply asks a question, and this test wants none.";
  if (graded.startsWith("the messages do not hold")) return `The reply leaves out what this test looks for: ${t.name}.`;
  // The grader's own words here are plain: how long, and the message.
  if (graded.startsWith("a message is over")) return `A${graded.slice(1)}`;
  const bad = d.bubbles.find((b) => graded.endsWith(`: ${b}`));
  if (bad === undefined) return `The reply is not what this test looks for: ${t.name}.`;
  const holds = (re: RegExp) => graded.startsWith(`a message holds ${re}: `);
  const never = DM_AI_TEST_NEVER.findIndex(holds);
  if (never >= 0) return `A message holds ${TEST_NEVER[never]}: ${bad}`;
  if ((e.mustNot ?? []).some(holds)) return `A message says what this test does not allow (${t.name}): ${bad}`;
  // What is left is the account's own capitals (Q31).
  return `A message is not in this account's style (${t.account === "guy" ? "all lowercase" : "each line starts with a capital"}): ${bad}`;
}
/** A saved Claude key that cannot be decrypted is never replaced by the server's key (C33). */
const KEY_UNREADABLE = { error: "The brand's saved Claude key could not be read. Save it again in the AI Responder, under Keys and live sources.", reason: "ai_key_unreadable" };

const deploySchema = z.object({ accountIds: z.array(z.string().min(1).max(40)).min(1).max(10), botOff: z.boolean() }).strict();
const linkSchema = z.object({ url: z.string().trim().min(1).max(500), whole: z.boolean() }).strict();
const rateSchema = z
  .object({ rating: z.enum(["up", "down"]).nullable(), correction: z.string().trim().min(1).max(500).optional() })
  .strict()
  .refine((b) => b.rating !== "down" || !!b.correction, { message: "A thumbs-down needs what it should have said." });

const toggleSchema = z.object({ off: z.boolean().optional(), resume: z.literal(true).optional() }).strict();
const bookSchema = z.object({ book: z.boolean() }).strict();
const autoLearnSchema = z.object({ on: z.boolean() }).strict();
const killSchema = z.object({ stopped: z.boolean() }).strict();
/** keys: try the saved Claude keys too. Only a person's press asks for it: each try is a paid call. */
const checkSchema = z.object({ keys: z.boolean().optional() }).strict();
/** lines: the chat before the test message, oldest first, for a question about the same chat. */
const testSchema = z
  .object({
    accountId: z.string().min(1).max(40),
    text: z.string().trim().min(1).max(1000),
    lines: z.array(z.object({ direction: z.enum(["in", "out"]), text: z.string().trim().min(1).max(1000) }).strict()).max(DM_AI_HISTORY).optional(),
    // How many of the answers so far came out of the ebook.
    bookAnswers: z.number().int().min(0).max(100).optional(),
  })
  .strict();

export function draftView(d: DmAiDraft): DmAiDraftView {
  return {
    id: d.id,
    status: d.status,
    origin: d.origin,
    bubbles: d.bubbles,
    note: d.note,
    reason: d.reason,
    sendAt: d.sendAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
  };
}

/** The same Claude call as the worker (db dmAiWriter): DM_AI_MODEL, on the brand's own key when it has one. */
let writer = dmAiWriter(Anthropic, env);
/** The check swaps the model. */
export const setTestWriter = (w: typeof writer): void => {
  writer = w;
};
/** One tiny message on a key. Any answer means the key works and has credit; an error is read like a reply's (modelError). */
const tryKey = (apiKey: string) =>
  new Anthropic({ apiKey, timeout: 20_000, maxRetries: 1 }).messages.create({ model: env.DM_AI_MODEL, max_tokens: 16, messages: [{ role: "user", content: "Say ok" }] });

export async function dmAiRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  app.addHook("onRequest", requireAuth);
  app.addHook("onRequest", dmWriteGuard);

  const killedAt = async (agencyId: string): Promise<Date | null> => {
    const row = await prisma.appSetting.findUnique({ where: { agencyId_key: { agencyId, key: KILL_KEY } } });
    const at = (row?.value as { at?: string } | null)?.at;
    return at ? new Date(at) : null;
  };

  /** The brand's row, its backup Claude key included. */
  const brandRow = async (agencyId: string, clientId: string) => withBackupKey(prisma, agencyId, clientId, await prisma.dmAiBrand.findUnique({ where: { clientId } }));
  /** Main array length of a source's JSON: the cars, the posts, the codes. */
  const countOf = (d: unknown): number | null =>
    Array.isArray(d) ? d.length : d && typeof d === "object" ? ((Object.values(d).find(Array.isArray) as unknown[] | undefined)?.length ?? null) : null;

  /** Where the AI can send on its own: Instagram through our Meta app, or TikTok through Zernio (TT1). */
  const canAutopilot = (s: DmSocial) =>
    s.platform === "tiktok"
      ? s.status === "connected" && !!s.providerAccountId && zernio() !== null
      : s.platform === "instagram" && transportOf(s) === "native" && s.dmAccount?.status === "active";

  /** Connected through the Instagram login: the only place the Responder is deployed. */
  const isNative = (s: DmSocial) => s.platform === "instagram" && transportOf(s) === "native" && s.dmAccount?.status === "active";
  /** The account as the website's text alerts know it: its Instagram handle, the name the worker sends with a handoff. */
  const alertAccount = (s: DmSocial) => s.dmAccount?.username ?? s.handle;

  async function accountViews(socials: DmSocial[], now: Date): Promise<Array<DmAiAccountView & { native: boolean }>> {
    const ids = socials.map((s) => s.dmAccount?.id).filter((x): x is string => !!x);
    const [rows, sent] = await Promise.all([
      prisma.dmAiSettings.findMany({ where: { dmAccountId: { in: ids } } }),
      // The same kinds as the daily cap, so "34 of 50 replies today" never passes 50 on follow-ups.
      prisma.dmAiDraft.groupBy({
        by: ["dmAccountId"],
        where: { dmAccountId: { in: ids }, status: "sent", sentHow: "auto", kind: { in: CAP_KINDS }, sentAt: { gt: new Date(now.getTime() - DAY) } },
        _count: { _all: true },
      }),
    ]);
    return socials.map((s) => {
      const row = rows.find((r) => r.dmAccountId === s.dmAccount?.id) ?? null;
      return {
        accountId: s.id,
        platform: dmPlatformOf(s.platform),
        handle: s.handle,
        transport: transportOf(s),
        canAutopilot: canAutopilot(s),
        native: isNative(s),
        settings: dmAiSettingsOf(row as unknown as Record<string, unknown> | null),
        updatedAt: row?.updatedAt.toISOString() ?? null,
        sentToday: sent.find((x) => x.dmAccountId === s.dmAccount?.id)?._count._all ?? 0,
      };
    });
  }

  /** The last run of the launch tests: when, how many passed, why it stopped, and the cases that failed (so the screen still lists them after a reload). Null: never run. */
  const lastTests = async (agencyId: string, clientId: string): Promise<{ at: string; passed: number; total: number; stopped: string | null; results: unknown[] } | null> => {
    const row = await prisma.appSetting.findUnique({ where: { agencyId_key: { agencyId, key: testsKey(clientId) } } });
    const v = row?.value as { at?: unknown; passed?: unknown; total?: unknown; stopped?: unknown; results?: unknown } | null | undefined;
    if (!(v && typeof v.at === "string" && typeof v.passed === "number" && typeof v.total === "number")) return null;
    const failed = Array.isArray(v.results) ? v.results.filter((r) => (r as { ok?: unknown } | null)?.ok === false) : [];
    return { at: v.at, passed: v.passed, total: v.total, stopped: typeof v.stopped === "string" ? v.stopped : null, results: failed };
  };

  /** The knowledge base's own rows: a page read through a whole-site link shows under its site, not on its own. */
  const kbTop = (clientId: string) => ({ clientId, scope: KB_SCOPE, parentId: null });
  const kbCounts = async (clientId: string) => {
    const groups = await prisma.knowledgeFile.groupBy({ by: ["status"], where: kbTop(clientId), _count: { _all: true } });
    const of = (status: string) => groups.find((g) => g.status === status)?._count._all ?? 0;
    return { total: groups.reduce((n, g) => n + g._count._all, 0), ready: of("ready"), reading: of("processing"), review: of("review") };
  };

  /**
   * The corrections saved for a brand, and how many of them are in front of
   * the model: core pinKnowledge keeps the newest ones that fit its room for
   * them (the typed ones before the learned ones), and one that no longer fits
   * is left out without a word. The screens get both numbers, so that is never
   * silent.
   */
  const correctionsOf = (docs: DmAiDoc[]): { saved: number; used: number } => {
    const all = docs.filter((k) => k.kind === "correction" && k.text.trim());
    const pinned = pinKnowledge(docs);
    return { saved: all.length, used: all.filter((k) => pinned.includes(k.text.trim())).length };
  };

  // -------------------------------------------------------------------------
  // The AI replies page
  // -------------------------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: { range?: string } }>("/clients/:id/dm/ai", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const now = new Date();
    const socials = await dmSocialAccounts(client.id, INBOX_PLATFORMS);
    const accounts = await accountViews(socials, now);
    const days = request.query.range === "today" ? 1 : request.query.range === "30" ? 30 : 7;
    const from = new Date(now.getTime() - days * DAY);
    if (days === 1) from.setTime(new Date(now).setUTCHours(0, 0, 0, 0));
    const monthFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const dayAgo = new Date(now.getTime() - DAY);
    const scope = { dmAccount: { clientId: client.id } };
    // Needs you leaves out the chats the AI is told to leave alone (pitch, personal, spam). A chat with no label still shows.
    const mayAnswer = { OR: [{ aiLabel: null }, { aiLabel: { notIn: [...DM_AI_NO_REPLY] } }] };

    const [handoffs, waitingNative, waitingZernio, drafts, monthCost, stageGroups, friends, offs, killed, brandSaved, lastDay, knowledge, tests] = await Promise.all([
      prisma.dmThread.findMany({ where: { ...scope, aiHandoffAt: { not: null }, status: { not: "done" } }, include: threadInclude, orderBy: { aiHandoffAt: "desc" }, take: 50 }),
      prisma.dmThread.findMany({
        where: { ...scope, ...mayAnswer, source: "native", aiHandoffAt: null, status: { not: "done" }, lastDirection: "in", lastInboundAt: { lt: new Date(now.getTime() - DM_AI_WAITING_MS) }, windowEndsAt: { gt: now } },
        include: threadInclude,
        orderBy: { lastInboundAt: "asc" },
        take: 50,
      }),
      // Zernio threads carry no direction: an unread one past the wait counts as waiting.
      prisma.dmThread.findMany({
        where: { ...scope, ...mayAnswer, source: "zernio", aiHandoffAt: null, status: { not: "done" }, unread: { gt: 0 }, lastMessageAt: { lt: new Date(now.getTime() - DM_AI_WAITING_MS), gt: dayAgo } },
        include: threadInclude,
        orderBy: { lastMessageAt: "asc" },
        take: 50,
      }),
      prisma.dmAiDraft.findMany({ where: { dmAccount: { clientId: client.id }, kind: { not: "like" }, createdAt: { gte: from } }, select: { status: true, kind: true, sentHow: true, costCents: true, threadId: true }, take: 20000 }),
      prisma.dmAiDraft.aggregate({ where: { dmAccount: { clientId: client.id }, createdAt: { gte: monthFrom } }, _sum: { costCents: true } }),
      prisma.dmContact.groupBy({ by: ["stage"], where: { dmAccount: { clientId: client.id } }, _count: { _all: true } }),
      prisma.dmContact.findMany({
        where: { dmAccount: { clientId: client.id }, tags: { some: { tag: { name: { equals: "friend", mode: "insensitive" } } } } },
        select: { id: true, displayName: true, handle: true, notes: true, tags: { select: { tag: { select: { name: true } } } }, dmAccount: { select: { platform: true } }, threads: { select: { id: true }, take: 1 } },
        take: 200,
      }),
      prisma.dmThread.findMany({ where: { ...scope, aiOff: true }, include: threadInclude, take: 200 }),
      killedAt(request.user.agencyId),
      brandRow(request.user.agencyId, client.id),
      // The last 24 hours, the same window as the daily cap: what went out on its own.
      prisma.dmAiDraft.findMany({
        where: { dmAccount: { clientId: client.id }, status: "sent", sentHow: "auto", sentAt: { gt: dayAgo } },
        select: { kind: true, threadId: true, bubbles: true },
        take: 5000,
      }),
      kbCounts(client.id),
      lastTests(request.user.agencyId, client.id),
    ]);
    // Handed off in the last 24 hours, by the chat's own stamp: a handoff counts whether or not a holding line went out.
    const handed = await prisma.dmThread.count({ where: { ...scope, aiHandoffAt: { gt: dayAgo } } });
    // The holding lines that went out in the listed chats, however long ago: a chat can wait in Needs you for days.
    const holding = await prisma.dmAiDraft.findMany({
      where: { threadId: { in: handoffs.map((t) => t.id) }, kind: "handoff", status: "sent" },
      select: { threadId: true, sentAt: true },
      take: 500,
    });

    const went = lastDay;
    // The holding line of a handoff reached the person: a sent handoff row since the chat was handed off.
    const holdingSent = (t: (typeof handoffs)[number]) => holding.some((d) => d.threadId === t.id && !!d.sentAt && !!t.aiHandoffAt && d.sentAt >= t.aiHandoffAt);
    const row = (t: (typeof handoffs)[number], why: "waiting" | "handoff"): DmAiQueueRow & { label: string | null; texted: string | null; holdingSent: boolean } => {
      const v = threadView(t);
      return {
        threadId: t.id,
        accountId: v.accountId,
        platform: v.platform,
        contact: v.contact,
        why,
        // Why, in words: the code in front of it is for the text to the owner.
        reason: why === "handoff" ? handoffOf(t.aiHandoffReason).why || "Not sure of the answer" : "No answer yet",
        since: (why === "handoff" ? t.aiHandoffAt : (t.lastInboundAt ?? t.lastMessageAt))?.toISOString() ?? null,
        preview: t.lastPreview,
        paused: !!t.pausedAt,
        aiOff: t.aiOff,
        label: t.aiLabel,
        // When the owner's phone got the text. Null: no text went out.
        texted: t.aiAlertAt?.toISOString() ?? null,
        holdingSent: why === "handoff" && holdingSent(t),
      };
    };
    const waiting = [...waitingNative, ...waitingZernio].map((t) => row(t, "waiting")).sort((a, b) => (a.since ?? "").localeCompare(b.since ?? ""));
    const queue = [...waiting, ...handoffs.map((t) => row(t, "handoff"))];

    const sent = drafts.filter((d) => d.status === "sent");
    // The holding line of a handoff is a sent row, yet the chat was handed off, not answered.
    const auto = sent.filter((d) => d.sentHow === "auto" && d.kind !== "handoff");
    const stages = Object.fromEntries(DM_STAGES.map((s) => [s, 0])) as Record<DmStage, number>;
    for (const g of stageGroups) if (g.stage in stages) stages[g.stage as DmStage] = g._count._all;
    const brand = dmAiBrandViewOf(brandSaved, decryptSecret);
    const answers = went.filter((d) => d.kind === "reply" || d.kind === "thanks");
    const out: DmAiOverview & { responder: object } = {
      responder: {
        today: {
          answered: new Set(answers.map((d) => d.threadId)).size,
          links: answers.filter((d) => d.bubbles.some((b) => LINK_RE.test(b))).length,
          handed,
          followUps: went.filter((d) => d.kind.startsWith("follow")).length,
          sent: went.filter((d) => CAP_KINDS.includes(d.kind)).length,
        },
        budgetCents: BUDGET_CENTS,
        tests,
        knowledge,
      },
      configured: !!env.ANTHROPIC_API_KEY || brand.hasAnthropicKey || brand.hasBackupKey,
      brand,
      killedAt: killed?.toISOString() ?? null,
      timezone: env.BUSINESS_TIMEZONE,
      accounts,
      queue,
      counts: { all: queue.length, waiting: waiting.length, handoff: handoffs.length },
      period: { from: from.toISOString(), to: now.toISOString() },
      stats: {
        answered: new Set(auto.map((d) => d.threadId)).size,
        handedOff: drafts.filter((d) => d.kind === "handoff" || d.status === "handoff").length,
        drafts: drafts.filter((d) => d.kind !== "handoff" && ["draft", "queued", "sent", "discarded"].includes(d.status)).length,
        sentAsIs: sent.filter((d) => d.sentHow === "as_is").length,
        edited: sent.filter((d) => d.sentHow === "edited").length,
        autoSent: auto.length,
        discarded: drafts.filter((d) => d.status === "discarded").length,
        costCents: drafts.reduce((a, d) => a + d.costCents, 0),
      },
      // ponytail: what the replies and drafts cost. Try a test message and the launch tests call the model too and
      // are not counted: they make no DmAiDraft row, and no table holds their cost. A cost column on the tests row if that ever matters.
      monthCostCents: monthCost._sum.costCents ?? 0,
      stages,
      never: {
        friends: friends.length,
        off: offs.length,
        list: [
          ...offs.map((t) => ({
            contactId: t.contactId,
            threadId: t.id,
            name: t.contact.displayName ?? t.contact.handle ?? "Someone",
            handle: t.contact.handle,
            platform: dmPlatformOf(t.dmAccount.platform),
            note: t.contact.notes,
            tags: t.contact.tags.map((x) => x.tag.name),
            via: "off" as const,
          })),
          ...friends.map((c) => ({
            contactId: c.id,
            threadId: c.threads[0]?.id ?? null,
            name: c.displayName ?? c.handle ?? "Someone",
            handle: c.handle,
            platform: dmPlatformOf(c.dmAccount.platform),
            note: c.notes,
            tags: c.tags.map((x) => x.tag.name),
            via: "friend" as const,
          })),
        ],
      },
    };
    return out;
  });

  /** The brand's live sources, contact email, disclosure and Claude keys. Keys are encrypted and never sent back. */
  app.put<{ Params: { id: string } }>("/clients/:id/dm/ai/brand", async (request, reply) => {
    const patch = dmAiBrandPatchSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const { sources, sourceKey, anthropicKey, backupKey, ...rest } = patch;
    if ((sources?.filter((s) => s.kind === "alert").length ?? 0) > 1) {
      return reply.status(400).send({ error: "A brand has one address for text alerts. Keep one alert source.", reason: "one_alert" });
    }
    // A link a person typed is untrusted: the server calls it, so its site must be on the public internet. The
    // address for text alerts too. It is looked up again before every call (sourceFetch, and the worker's own check).
    for (const s of sources ?? []) {
      const { hostname, pathname } = new URL(s.url);
      if (!(await publicHost(hostname))) {
        return reply.status(400).send({ error: "A source link must point to a site on the public internet.", reason: "private_source" });
      }
      const host = hostname.toLowerCase().replace(/\.$/, "");
      if (KB_NEVER_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) && !PRIVATE_SITE_FEEDS.test(pathname)) {
        return reply.status(400).send({ error: "That site is private. The AI reads only its fleet feed, its knowledge feeds and the address for text alerts.", reason: "private_path" });
      }
    }
    const before = await brandRow(request.user.agencyId, client.id);
    const had = dmAiBrandOf(before, decryptSecret);
    // Read as they will be after this save, so it holds whichever of the two is new. No key of its own: the server's writes first.
    const writesFirst = (anthropicKey === undefined ? had.anthropicKey : anthropicKey) ?? env.ANTHROPIC_API_KEY;
    if ((anthropicKey || backupKey) && writesFirst === (backupKey === undefined ? had.backupKey : backupKey)) {
      return reply.status(400).send({ error: "The backup key is the same key as the first one, so it would stop with it. Use a key from another Claude Console account.", reason: "same_key" });
    }
    // What an account answers with on its own cannot be taken away under it. Without the key the replies would
    // move to the server's key, with no limit of its own. Without the address for text alerts a handoff would
    // text nobody. Deploy checked both, so both stay until the account is off.
    const noKey = anthropicKey === null;
    const noAlert = !!sources && !sources.some((s) => s.kind === "alert") && had.sources.some((s) => s.kind === "alert");
    if ((noKey || noAlert) && (await prisma.dmAiSettings.findMany({ where: { enabled: true, mode: "autopilot", dmAccount: { clientId: client.id } }, select: { id: true }, take: 1 })).length) {
      return noKey
        ? reply.status(400).send({ error: "An account answers on its own with this Claude key. Turn the AI Responder off for it first, then remove the key.", reason: "key_in_use" })
        : reply.status(400).send({ error: "An account answers on its own, and a handoff texts the owner through this address. Turn the AI Responder off for it first, then remove the address.", reason: "alert_in_use" });
    }
    const enc = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : encryptSecret(v));
    // The source key belongs to the sites it was saved for: a source on a new site drops it until it is pasted again.
    // A web page source never gets the key, so its site is not one of them.
    const origin = (u: string) => new URL(u).origin;
    const known = new Set(had.sources.filter((s) => s.kind !== "page").map((s) => origin(s.url)));
    const newSite = !!sources && !!before.sourceKeyEnc && sourceKey === undefined && sources.some((s) => s.kind !== "page" && !known.has(origin(s.url)));
    const data = {
      ...rest,
      ...(sources ? { sources: sources as unknown as Prisma.InputJsonValue } : {}),
      sourceKeyEnc: newSite ? null : enc(sourceKey),
      anthropicKeyEnc: enc(anthropicKey),
      updatedById: await actingUserId(request),
    };
    const writes: Prisma.PrismaPromise<unknown>[] = [prisma.dmAiBrand.upsert({ where: { clientId: client.id }, create: { clientId: client.id, ...data }, update: data })];
    const backup = { agencyId: request.user.agencyId, key: backupKeyName(client.id) };
    if (backupKey) {
      const value = { enc: encryptSecret(backupKey) };
      writes.push(prisma.appSetting.upsert({ where: { agencyId_key: backup }, create: { ...backup, value }, update: { value } }));
    } else if (backupKey === null) writes.push(prisma.appSetting.deleteMany({ where: backup }));
    // Both or neither: a key that moves from one place to the other is never lost in between.
    await prisma.$transaction(writes);
    return { brand: dmAiBrandViewOf(await brandRow(request.user.agencyId, client.id), decryptSecret) };
  });

  /**
   * Check sources: every source read now, fresh. Only whether it worked and
   * how many rows, never the data or a key. The address for text alerts is
   * tried too (tryAlert, no text is sent): its row says why when it is not good.
   * With { keys: true } each saved Claude key gets one tiny message and a row
   * of its own. The setup screen calls this on its own and never asks for that.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/brand/check", async (request, reply) => {
    const { keys } = checkSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const saved = await brandRow(request.user.agencyId, client.id);
    const brand = dmAiBrandOf(saved, decryptSecret);
    const k = await fetchDmKnowledge(client.id, brand, { fresh: true, fetchImpl: sourceFetch });
    const results: Array<{ kind: string; label: string; url: string; ok: boolean; error: string | null; count: number | null }> = k.results.map((r) => ({
      kind: r.kind,
      label: r.label,
      url: r.url,
      ok: r.ok,
      error: r.error,
      count: r.ok ? countOf(r.data) : null,
    }));
    const alert = brand.sources.find((s) => s.kind === "alert");
    if (alert) {
      const ig = (await dmSocialAccounts(client.id, INBOX_PLATFORMS)).find((s) => s.platform === "instagram");
      const error = await tryAlert(brand, ig && alertAccount(ig), request.log);
      results.push({ kind: "alert", label: DM_AI_SOURCE_INFO.alert.label, url: alert.url, ok: !error, error, count: null });
    }
    if (keys) {
      const rows = [
        { kind: "key", label: "Claude API key", enc: saved.anthropicKeyEnc, key: brand.anthropicKey },
        { kind: "backup_key", label: "Backup Claude API key", enc: saved.backupKeyEnc, key: brand.backupKey },
      ].filter((k) => k.enc);
      results.push(
        ...(await Promise.all(
          rows.map(async ({ kind, label, key }) => {
            const error = key ? await tryKey(key).then(() => null, (e: unknown) => modelError(e, request.log).text) : KEY_UNREADABLE.error;
            return { kind, label, url: "", ok: !error, error, count: null };
          }),
        )),
      );
    }
    return { results };
  });

  /**
   * One account's settings: its voice, links, waits and the switch.
   * Autopilot only where the AI can actually send: Instagram through our Meta
   * app, or TikTok. An Instagram account is turned on, and put on autopilot,
   * by Deploy alone, which makes every check first. Messenger and TikTok are
   * switched here, as they were before the Responder.
   */
  app.put<{ Params: { id: string; accountId: string } }>("/clients/:id/dm/ai/:accountId", async (request, reply) => {
    const patch = dmAiSettingsPatchSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const socials = await dmSocialAccounts(client.id, INBOX_PLATFORMS);
    const s = socials.find((x) => x.id === request.params.accountId);
    if (!s) return reply.status(404).send({ error: "account not found" });
    if (patch.mode === "autopilot" && !canAutopilot(s)) {
      return reply.status(400).send({
        error:
          s.platform === "facebook"
            ? "Messenger is reply only through Zernio, so the AI never sends there on its own. It can write drafts for you to send."
            : "Autopilot needs this Instagram account connected through Torerone's Meta app. Until then the AI writes drafts only.",
        reason: "autopilot_needs_native",
      });
    }
    const had = s.dmAccount ? await prisma.dmAiSettings.findUnique({ where: { dmAccountId: s.dmAccount.id } }) : null;
    // The Deploy gate is Instagram's, through our Meta app or not. Messenger and TikTok are switched here.
    const gated = s.platform === "instagram";
    if (gated && patch.enabled === true && !had?.enabled) {
      return reply.status(400).send({ error: "The AI Responder is turned on with Deploy, which checks the keys, the knowledge base and the test messages first.", reason: "use_deploy" });
    }
    // An account that is on and was set back to drafts goes back to answering on its own through Deploy too:
    // the key or the address for text alerts may have been removed while it only wrote drafts.
    if (gated && patch.mode === "autopilot" && had?.enabled && had.mode !== "autopilot") {
      return reply.status(400).send({ error: "Answering on its own is turned on with Deploy, which checks the keys, the live sources and the knowledge base first.", reason: "use_deploy" });
    }
    // Messenger, TikTok and Zernio Instagram get a DM row the first time anything hangs off them.
    const dm =
      s.dmAccount ??
      (await prisma.dmAccount.upsert({
        where: { socialAccountId: s.id },
        create: { clientId: client.id, socialAccountId: s.id, platform: s.platform, transport: "zernio", username: s.handle },
        update: {},
      }));
    const current = dmAiSettingsOf(had as unknown as Record<string, unknown> | null);
    const min = patch.replyDelayMinSec ?? current.replyDelayMinSec;
    const max = patch.replyDelayMaxSec ?? current.replyDelayMaxSec;
    if (min > max) return reply.status(400).send({ error: "The shortest wait cannot be longer than the longest." });
    const userId = await actingUserId(request);
    const data = {
      ...patch,
      // Turned on now (TT1): TikTok answers only messages after this, never the history. Instagram gets its stamp from Deploy.
      ...(patch.enabled === true && !current.enabled ? { enabledAt: new Date() } : {}),
      ...(patch.links ? { links: patch.links as unknown as Prisma.InputJsonValue } : {}),
      ...(patch.lessons ? { lessons: patch.lessons as unknown as Prisma.InputJsonValue } : {}),
      updatedById: userId,
    };
    await prisma.dmAiSettings.upsert({ where: { dmAccountId: dm.id }, create: { dmAccountId: dm.id, ...data }, update: data });
    // Turned off, or back to drafts: nothing already queued goes out on its own. A reply or a holding line
    // stays as a draft for a person. A follow-up or a thanks has no words yet, or is not worth a person's send: it is dropped.
    if (patch.enabled === false || patch.mode === "drafts") {
      await prisma.dmAiDraft.updateMany({ where: { dmAccountId: dm.id, status: "queued", kind: { notIn: DRAFT_KINDS } }, data: { status: "discarded", sendAt: null, reason: "Autopilot was turned off" } });
      const left = "Autopilot was turned off: left as a draft";
      // One that used up a free answer from the ebook keeps saying so: the worker counts it when a person sends it.
      await prisma.dmAiDraft.updateMany({ where: { dmAccountId: dm.id, status: "queued", kind: { in: DRAFT_KINDS }, reason: { startsWith: DM_AI_BOOK_WHY } }, data: { status: "draft", sendAt: null, reason: `${DM_AI_BOOK_WHY}. ${left}` } });
      await prisma.dmAiDraft.updateMany({ where: { dmAccountId: dm.id, status: "queued", kind: { in: DRAFT_KINDS } }, data: { status: "draft", sendAt: null, reason: left } });
    }
    const fresh = await dmSocialAccounts(client.id, INBOX_PLATFORMS);
    return { account: (await accountViews(fresh.filter((x) => x.id === s.id), new Date()))[0] };
  });

  /** The agency's kill switch: no AI reply goes out on its own anywhere while it is on. Drafts keep coming. */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/kill", async (request, reply) => {
    const body = killSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const agencyId = request.user.agencyId;
    if (body.stopped) {
      const value = { at: new Date().toISOString(), by: await actingUserId(request) };
      await prisma.appSetting.upsert({ where: { agencyId_key: { agencyId, key: KILL_KEY } }, create: { agencyId, key: KILL_KEY, value }, update: { value } });
    } else {
      await prisma.appSetting.deleteMany({ where: { agencyId, key: KILL_KEY } });
    }
    return { killedAt: (await killedAt(agencyId))?.toISOString() ?? null };
  });

  /**
   * Try a test message: what the AI would answer, through the same steps as a
   * real chat (core dmAiTurn), counted as the start of a chat. Nothing is sent or saved.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/test", async (request, reply) => {
    const body = testSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const s = (await dmSocialAccounts(client.id, INBOX_PLATFORMS)).find((x) => x.id === body.accountId);
    if (!s) return reply.status(404).send({ error: "account not found" });
    const saved = await brandRow(request.user.agencyId, client.id);
    const brand = dmAiBrandOf(saved, decryptSecret);
    // A saved Claude key that cannot be read: say so, never the server's key in its place.
    if (saved.anthropicKeyEnc && !brand.anthropicKey) return reply.status(503).send(KEY_UNREADABLE);
    if (!env.ANTHROPIC_API_KEY && !brand.anthropicKey && !brand.backupKey) return reply.status(503).send({ error: "The server has no ANTHROPIC_API_KEY, so the AI cannot write.", reason: "ai_not_configured" });
    const row = s.dmAccount ? await prisma.dmAiSettings.findUnique({ where: { dmAccountId: s.dmAccount.id } }) : null;
    const settings = dmAiSettingsOf(row as unknown as Record<string, unknown> | null);
    const name = await prisma.client.findUnique({ where: { id: client.id }, select: { name: true } });
    const lines = [...(body.lines ?? []), { direction: "in" as const, text: body.text }];
    const knowledge = await responderDocs(prisma, client.id);
    try {
      const r = await dmAiTurn({
        clientId: client.id,
        brandName: name?.name ?? "this brand",
        handle: s.handle,
        channel: dmAiChannelOf(dmPlatformOf(s.platform)),
        settings,
        brand,
        text: body.text,
        name: "Test",
        lines,
        bookAnswers: body.bookAnswers,
        now: new Date(),
        timeZone: env.BUSINESS_TIMEZONE,
        rules: true,
        knowledge,
        write: writer,
        needsDisclosure: () => true,
        // As the worker says it (C9): a no-reply label silences a native Instagram chat only.
        native: isNative(s),
        fetchImpl: sourceFetch,
      });
      const sources = r.sources.length ? r.sources.map((x) => ({ kind: x.kind, label: x.label, ok: x.ok })) : undefined;
      // They asked not to be messaged: nothing is sent, and the AI stays out of the chat.
      if (r.step === "optout") return { action: "ignore", label: null, handoff: "none", asked: false, bubbles: [], reason: r.reason, optOut: true };
      // What it read: the live sources that answered, then the stored rows in front of the model.
      const pinned = knowledge.filter((k) => k.kind === "study" && k.text.trim()).map((k) => k.title);
      // Only the corrections that are in front of the model: the newest ones, as many as their room holds.
      const fixes = correctionsOf(knowledge).used;
      const used = [
        ...r.sources.filter((x) => x.ok).map((x) => ({ kind: "live" as const, name: x.label })),
        ...[...new Set([...r.picked, ...pinned])].map((name) => ({ kind: "stored" as const, name })),
        ...(fixes ? [{ kind: "stored" as const, name: fixes === 1 ? "1 correction" : `${fixes} corrections` }] : []),
      ];
      // A handoff rule, a photo or a source that is down comes back as a handoff with its code and the holding line.
      const d = r.decision;
      return { action: d.action, label: d.label, handoff: d.handoff, asked: d.asked, bubbles: dmAiOneMessage(d.bubbles), reason: d.reason, note: d.note, ...(d.react ? { react: d.react } : {}), ...(d.book ? { book: true } : {}), rule: r.rule, sources, source: used[0]?.name ?? null, used };
    } catch (e) {
      return reply.status(502).send({ error: modelError(e, request.log).text });
    }
  });

  const ownedThread = (threadId: string, clientId: string, agencyId: string) =>
    prisma.dmThread.findFirst({ where: { id: threadId, dmAccount: { clientId, client: { agencyId, deletedAt: null } } }, include: threadInclude });

  /** The per-chat switch, and "Let the AI answer again" after a handoff or a pause. */
  app.post<{ Params: { id: string; threadId: string } }>("/clients/:id/dm/threads/:threadId/ai", async (request, reply) => {
    const body = toggleSchema.parse(request.body ?? {});
    const t = await ownedThread(request.params.threadId, request.params.id, request.user.agencyId);
    if (!t) return reply.status(404).send({ error: "thread not found" });
    // Let the AI answer again: the handoff is over, so "the owner was texted" goes with it and the next handoff texts again.
    const data: Prisma.DmThreadUpdateInput = body.resume
      ? { aiOff: false, aiHandoffAt: null, aiHandoffReason: null, aiPausedUntil: null, aiAlertAt: null }
      : body.off !== undefined
        ? { aiOff: body.off }
        : {};
    const fresh = await prisma.dmThread.update({ where: { id: t.id }, data, include: threadInclude });
    if (body.off) await prisma.dmAiDraft.updateMany({ where: { threadId: t.id, status: "queued" }, data: { status: "discarded", reason: "The AI Responder was turned off in this chat" } });
    return { thread: threadView(fresh) };
  });

  /** "Draft with AI": the worker writes it; the Inbox's poll shows it in the composer. Never sent. */
  app.post<{ Params: { id: string; threadId: string } }>("/clients/:id/dm/threads/:threadId/ai-draft", async (request, reply) => {
    const t = await ownedThread(request.params.threadId, request.params.id, request.user.agencyId);
    if (!t) return reply.status(404).send({ error: "thread not found" });
    // Also for an account the AI is off for, or one not connected through Instagram yet (DESIGN 4.6): a person
    // asked, the draft waits for that person, and nothing here turns the AI on or sends.
    const brand = dmAiBrandOf(await brandRow(request.user.agencyId, request.params.id), decryptSecret);
    if (!env.ANTHROPIC_API_KEY && !brand.anthropicKey && !brand.backupKey) {
      return reply.status(503).send({ error: "The server has no ANTHROPIC_API_KEY, so the AI cannot write.", reason: "ai_not_configured" });
    }
    await knowledgeQueue.enqueue("dm", { kind: "ai-draft", threadId: t.id, by: await actingUserId(request) });
    return reply.status(202).send({ queued: true });
  });

  app.post<{ Params: { id: string; draftId: string } }>("/clients/:id/dm/ai/drafts/:draftId/discard", async (request, reply) => {
    const d = await prisma.dmAiDraft.findFirst({
      where: { id: request.params.draftId, dmAccount: { clientId: request.params.id, client: { agencyId: request.user.agencyId, deletedAt: null } } },
    });
    if (!d) return reply.status(404).send({ error: "draft not found" });
    if (d.status === "draft" || d.status === "queued") {
      await prisma.dmAiDraft.update({ where: { id: d.id }, data: { status: "discarded", reason: "Discarded by the team", sendAt: null } });
    }
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Deploy, and the launch tests
  // -------------------------------------------------------------------------

  /**
   * Deploy: the one place an Instagram account is turned on. Every check is
   * made here, on the server, whatever the screen showed. The address for
   * text alerts is tried, not only looked for (tryAlert). The test messages
   * and the old-bot tick are for a first launch: an account Deploy itself
   * turned on before (it left its mark, deployedKey) is switched back on with
   * the key, source, alert, Instagram and knowledge checks only.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/deploy", async (request, reply) => {
    const body = deploySchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const chosen = (await dmSocialAccounts(client.id, INBOX_PLATFORMS)).filter((s) => body.accountIds.includes(s.id));
    if (chosen.length !== new Set(body.accountIds).size) return reply.status(404).send({ error: "account not found" });
    const refuse = (reason: string, error: string) => reply.status(400).send({ error, reason });

    const saved = await brandRow(request.user.agencyId, client.id);
    const brand = dmAiBrandOf(saved, decryptSecret);
    if (!brand.anthropicKey) {
      return refuse("needs_key", saved.anthropicKeyEnc ? "The saved Claude key could not be read. Save it again, then deploy." : "Save the brand's Claude key first. The AI writes with it.");
    }
    const live = brand.sources.filter((s) => s.kind !== "alert");
    if (!live.length) return refuse("needs_source_key", "Add the website's live sources first. The AI reads prices and open dates from them.");
    if (!brand.sourceKey) return refuse("needs_source_key", "Save the website key first. The AI reads the live sources with it.");
    const down = (await fetchDmKnowledge(client.id, brand, { fresh: true, fetchImpl: sourceFetch })).results.filter((r) => !r.ok);
    if (down.length) {
      return refuse("needs_source_key", `These live sources could not be read just now: ${down.map((r) => r.label).join(", ")}. Check the website key and the links, then deploy.`);
    }
    if (!brand.sources.some((s) => s.kind === "alert")) {
      return refuse("needs_alert", "Add the address for text alerts to the live sources first. Without it a handoff sends no text to the owner.");
    }
    const other = chosen.find((s) => !isNative(s));
    if (other) {
      return refuse(
        "autopilot_needs_native",
        `${other.platform === "instagram" ? `@${other.handle}` : "That account"} is not connected through Instagram yet. The AI answers on its own only on an Instagram account connected through Torerone's Meta app.`,
      );
    }
    // Something the AI would really read: a ready row with words in it. A site row holds none itself, its pages do.
    if (!(await prisma.knowledgeFile.count({ where: { clientId: client.id, scope: KB_SCOPE, status: "ready", kind: { not: "site" }, extractedText: { not: "" } } }))) {
      return refuse("no_knowledge", "The knowledge base has nothing the AI can read yet. Add the website or a file, and wait until it reads Ready.");
    }
    const rows = await prisma.dmAiSettings.findMany({ where: { dmAccountId: { in: chosen.map((s) => s.dmAccount!.id) } } });
    const rowOf = (s: DmSocial) => rows.find((r) => r.dmAccountId === s.dmAccount!.id);
    const agencyId = request.user.agencyId;
    const marks = await Promise.all(chosen.map((s) => prisma.appSetting.findUnique({ where: { agencyId_key: { agencyId, key: deployedKey(s.dmAccount!.id) } }, select: { id: true } })));
    if (marks.some((m) => !m)) {
      const t = await lastTests(agencyId, client.id);
      // A run of another list of tests (an older build's) is not a run of these.
      if (!t || t.total !== DM_AI_TESTS.length) return refuse("tests_not_passed", "Run the test messages first. Every one has to pass before the AI goes live.");
      if (t.passed !== t.total) return refuse("tests_not_passed", `${t.total - t.passed} of ${t.total} test messages did not pass. Fix what they show, run them again, then deploy.`);
      if (!(Date.now() - Date.parse(t.at) < DAY)) return refuse("tests_not_passed", "The last run of the test messages is over a day old. Run them again, then deploy.");
      if (!body.botOff) return refuse("bot_still_on", "Switch the old keyword bot off first, then tick the box. Two bots would answer the same chat.");
    }
    // A saved address is not a working one: the key may lack the permission, or the link may be wrong. Tried last,
    // when everything else is in place, so the website is asked once for a launch. No text is sent.
    const alertWhy = await tryAlert(brand, alertAccount(chosen[0]!), request.log);
    if (alertWhy) return refuse("needs_alert", alertWhy);
    const userId = await actingUserId(request);
    const at = new Date();
    for (const s of chosen) {
      // Any hour: Deploy clears the quiet hours. The owner's own reply pauses the AI in that chat for the default
      // hours: no screen shows those two, so an old row's values would stand unseen. enabledAt moves only when the account was off.
      const { pauseOnTeamReply, resumeAfterHours } = DM_AI_DEFAULTS;
      const data = { enabled: true, mode: "autopilot", quietStartHour: null, quietEndHour: null, pauseOnTeamReply, resumeAfterHours, updatedById: userId, ...(rowOf(s)?.enabled ? {} : { enabledAt: at }) };
      await prisma.dmAiSettings.upsert({ where: { dmAccountId: s.dmAccount!.id }, create: { dmAccountId: s.dmAccount!.id, ...data }, update: data });
      const key = deployedKey(s.dmAccount!.id);
      await prisma.appSetting.upsert({ where: { agencyId_key: { agencyId, key } }, create: { agencyId, key, value: { at: at.toISOString() } }, update: {} });
    }
    return { ok: true, accounts: await accountViews(await dmSocialAccounts(client.id, INBOX_PLATFORMS), new Date()) };
  });

  // ponytail: one run at a time per brand, kept in this process. A row lock if the API ever runs as more than one process.
  const testRuns = new Set<string>();

  /**
   * The launch tests, against the real model on the brand's own key,
   * through the same steps as a real chat (core dmAiTurn) with the brand's
   * live sources and knowledge base, and with the brand's own choice about the
   * automated-assistant line: what is tested is what ships. Nothing is sent to
   * anyone. The result is kept for Deploy, which needs every test passed
   * inside the last 24 hours. A failed test says why in words; the grader's
   * own sentence goes to the log. An error no later call can get past (the
   * key, its limit, its billing) stops the run: the rest is not asked.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/tests/run", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const saved = await brandRow(request.user.agencyId, client.id);
    const brand = dmAiBrandOf(saved, decryptSecret);
    if (saved.anthropicKeyEnc && !brand.anthropicKey) return reply.status(503).send(KEY_UNREADABLE);
    if (!brand.anthropicKey) return reply.status(400).send({ error: "Save the brand's Claude key first. The test messages run on it.", reason: "needs_key" });
    const ig = (await dmSocialAccounts(client.id, INBOX_PLATFORMS)).filter((s) => s.platform === "instagram");
    if (!ig.length) return reply.status(400).send({ error: "Connect an Instagram account first. The test messages are written in each account's own voice.", reason: "no_account" });
    if (testRuns.has(client.id)) return reply.status(409).send({ error: "The test messages are already running. Give them a minute.", reason: "tests_running" });
    testRuns.add(client.id);
    try {
      const [rows, name, knowledge] = await Promise.all([
        prisma.dmAiSettings.findMany({ where: { dmAccountId: { in: ig.map((s) => s.dmAccount?.id).filter((x): x is string => !!x) } } }),
        prisma.client.findUnique({ where: { id: client.id }, select: { name: true } }),
        responderDocs(prisma, client.id),
      ]);
      // Each case names its account: "guy" is the personal one (all lowercase), "rents" the business one.
      // ponytail: matched by that word in the handle, else the first and the last Instagram account. A field on the account if a second brand ever runs these.
      const accountOf = (t: DmAiTest) => ig.find((s) => s.handle.toLowerCase().includes(t.account)) ?? (t.account === "guy" ? ig[ig.length - 1]! : ig[0]!);
      const now = new Date();
      const brandName = name?.name ?? "this brand";
      const line = dmAiDisclosureText(brandName, brand.discloseText);
      type Result = { id: string; name: string; ok: boolean; why: string | null; bubbles: string[] };
      const stop: { why: string | null } = { why: null };
      const one = async (t: DmAiTest): Promise<Result> => {
        const s = accountOf(t);
        try {
          const r = await dmAiTurn({
            clientId: client.id,
            brandName,
            handle: s.handle,
            channel: "Instagram",
            settings: dmAiSettingsOf((rows.find((x) => x.dmAccountId === s.dmAccount?.id) ?? null) as unknown as Record<string, unknown> | null),
            brand,
            text: t.lines.filter((l) => l.direction === "in").at(-1)?.text ?? null,
            name: null,
            lines: t.lines,
            bookAnswers: t.bookAnswers,
            now,
            timeZone: env.BUSINESS_TIMEZONE,
            rules: true,
            knowledge,
            write: writer,
            // The brand's own choice, not a forced off: a test chat counts as the start of a chat, as Try a test message
            // does. So when the brand has the automated-assistant line on, it opens the reply here too. The line itself is not graded.
            needsDisclosure: () => true,
            // As the worker says it (C9): a no-reply label silences a native Instagram chat only.
            native: isNative(s),
            fetchImpl: sourceFetch,
          });
          // A turn that stopped as an opt-out has no decision: the grader takes null, and passes the one case that expects it.
          const d = r.step === "optout" ? null : r.decision;
          const graded = gradeDmAiTest(t, d, line);
          if (graded) request.log.info({ test: t.id, graded }, "dm ai: a launch test did not pass");
          return { id: t.id, name: t.name, ok: !graded, why: graded && d ? dmAiTestWhy(t, d, graded) : graded, bubbles: d?.bubbles ?? [] };
        } catch (e) {
          const failed = modelError(e, request.log);
          if (failed.stops) stop.why = failed.text;
          return { id: t.id, name: t.name, ok: false, why: failed.text, bubbles: [] };
        }
      };
      // ponytail: 4 chats at a time inside the request, about a minute in all. A queue job if a run ever outgrows a request.
      const results: Result[] = [];
      for (let i = 0; i < DM_AI_TESTS.length; i += 4) {
        const batch = DM_AI_TESTS.slice(i, i + 4);
        results.push(...(stop.why ? batch.map((t) => ({ id: t.id, name: t.name, ok: false, why: stop.why, bubbles: [] })) : await Promise.all(batch.map(one))));
      }
      const out = { at: now.toISOString(), passed: results.filter((r) => r.ok).length, total: results.length, stopped: stop.why, results };
      const agencyId = request.user.agencyId;
      await prisma.appSetting.upsert({ where: { agencyId_key: { agencyId, key: testsKey(client.id) } }, create: { agencyId, key: testsKey(client.id), value: out }, update: { value: out } });
      return out;
    } finally {
      testRuns.delete(client.id);
    }
  });

  // -------------------------------------------------------------------------
  // Sent by AI, and the thumbs
  // -------------------------------------------------------------------------

  /** The correction a thumbs-down taught, by draft: one knowledge row per rated reply. */
  const fixUrl = (draftId: string) => `draft:${draftId}`;

  /** Every message the AI sent on its own, newest first: who, the label, what they asked and what it replied. */
  app.get<{ Params: { id: string }; Querystring: { accountId?: string; label?: string; cursor?: string; limit?: string } }>("/clients/:id/dm/ai/sent", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const q = request.query;
    const socials = (await dmSocialAccounts(client.id, INBOX_PLATFORMS)).filter((s) => !q.accountId || s.id === q.accountId);
    if (q.accountId && !socials.length) return reply.status(404).send({ error: "account not found" });
    const own = { dmAccount: { clientId: client.id, ...(q.accountId ? { socialAccountId: q.accountId } : {}) }, status: "sent", sentHow: "auto", kind: { not: "like" } };
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 100);
    const [found, sentToday] = await Promise.all([
      prisma.dmAiDraft.findMany({
        where: { ...own, ...((DM_AI_LABELS as readonly string[]).includes(q.label ?? "") ? { thread: { aiLabel: q.label } } : {}) },
        include: {
          thread: { select: { aiLabel: true, contact: { select: { displayName: true, handle: true } } } },
          dmAccount: { select: { socialAccount: { select: { id: true, handle: true } } } },
        },
        orderBy: [{ sentAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
      prisma.dmAiDraft.count({ where: { ...own, kind: { in: CAP_KINDS }, sentAt: { gt: new Date(Date.now() - DAY) } } }),
    ]);
    const page = found.slice(0, limit);
    const fixes = page.length
      ? await prisma.knowledgeFile.findMany({ where: { clientId: client.id, scope: KB_SCOPE, sourceUrl: { in: page.map((d) => fixUrl(d.id)) } }, select: { sourceUrl: true, note: true } })
      : [];
    return {
      rows: page.map((d) => ({
        id: d.id,
        at: (d.sentAt ?? d.updatedAt).toISOString(),
        accountId: d.dmAccount.socialAccount.id,
        handle: d.dmAccount.socialAccount.handle,
        label: d.thread.aiLabel,
        kind: d.kind,
        asked: d.note,
        bubbles: d.bubbles,
        handed: d.kind === "handoff",
        rating: d.rating === "up" || d.rating === "down" ? d.rating : null,
        taught: fixes.find((f) => f.sourceUrl === fixUrl(d.id))?.note ?? null,
        threadId: d.threadId,
        contactName: d.thread.contact.displayName ?? d.thread.contact.handle,
      })),
      next: found.length > limit ? page[page.length - 1]!.id : null,
      sentToday,
    };
  });

  /**
   * Thumbs on a sent reply. A thumbs-down comes with what it should have said,
   * and that becomes one correction in the knowledge base, in front of the
   * model in every later chat on both accounts. Thumbs-up, or clearing the
   * rating, removes the correction again.
   */
  app.post<{ Params: { id: string; draftId: string } }>("/clients/:id/dm/ai/drafts/:draftId/rate", async (request, reply) => {
    const body = rateSchema.parse(request.body ?? {});
    const d = await prisma.dmAiDraft.findFirst({
      where: { id: request.params.draftId, status: "sent", dmAccount: { clientId: request.params.id, client: { agencyId: request.user.agencyId, deletedAt: null } } },
    });
    if (!d) return reply.status(404).send({ error: "reply not found" });
    const clientId = request.params.id;
    const sourceUrl = fixUrl(d.id);
    const fix = body.rating === "down" ? body.correction! : null;
    // A correction is sent to customers in the AI's words, so it never names the agency, its people or the software.
    if (fix && DM_AI_NAMES_RE.test(fix)) {
      return reply.status(400).send({ error: "A correction cannot name the agency, its people or the software behind the replies.", reason: "names_agency" });
    }
    await prisma.dmAiDraft.update({ where: { id: d.id }, data: { rating: body.rating } });
    if (!fix) {
      await prisma.knowledgeFile.deleteMany({ where: { clientId, scope: KB_SCOPE, sourceUrl } });
      return { rating: body.rating, taught: null };
    }
    const now = new Date();
    // The AI's own note of what they asked, else the reply it is correcting. Never their message. The model is told to keep names
    // and numbers out of its note; an email, a phone number or a handle that slipped in is taken out here, since every later chat reads this.
    const asked = String(scrubKnowledge(d.note ?? "")).replace(/@[\w.]+/g, "[removed]").trim();
    const when = asked ? `When they ask: ${asked}` : `When you would say: ${d.bubbles.join(" / ")}`;
    const data = {
      name: `Correction, ${now.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: env.BUSINESS_TIMEZONE })}`,
      extractedText: `${when}\nSay: ${fix}`,
      note: fix,
      status: "ready",
      fetchedAt: now,
    };
    await prisma.knowledgeFile.upsert({
      where: { clientId_scope_sourceUrl: { clientId, scope: KB_SCOPE, sourceUrl } },
      create: { clientId, kind: "correction", storageKey: "", scope: KB_SCOPE, sourceUrl, ...data },
      update: data,
    });
    // How many corrections the AI reads now: when used is under saved, the oldest ones no longer fit.
    return { rating: body.rating, taught: fix, corrections: correctionsOf(await responderDocs(prisma, clientId)) };
  });

  // -------------------------------------------------------------------------
  // The knowledge base
  // -------------------------------------------------------------------------

  const kbSelect = { id: true, name: true, kind: true, status: true, note: true, fetchedAt: true, sourceUrl: true, storageKey: true, _count: { select: { pages: true } } } satisfies Prisma.KnowledgeFileSelect;
  type KbRow = Prisma.KnowledgeFileGetPayload<{ select: typeof kbSelect }>;
  /**
   * One source as the screen lists it. Never its text: that is for the model,
   * not for the list. removable false: Remove would not really take it away
   * (KB_KEPT), and removableWhy says why.
   */
  const sourceView = (r: KbRow) => {
    const link = /^https?:\/\//i.test(r.sourceUrl ?? "") ? r.sourceUrl!.replace(/^https?:\/\//i, "").replace(/\/$/, "") : null;
    const kept = KB_KEPT[r.kind];
    return {
      id: r.id,
      group: KB_GROUP[r.kind] ?? "Files",
      kind: r.kind,
      name: r.name,
      meta: link && link !== r.name ? link : null,
      status: r.status === "processing" ? "reading" : r.status,
      note: r.note,
      fetchedAt: r.fetchedAt?.toISOString() ?? null,
      removable: !kept,
      ...(kept ? { removableWhy: kept } : {}),
      ...(r.kind === "site" ? { pages: r._count.pages } : {}),
    };
  };
  /** A source of this brand's knowledge base, for a caller of the brand's own agency. */
  const ownedSource = async (fileId: string, clientId: string, agencyId: string) => {
    const client = await ownedClient(clientId, agencyId);
    return client ? prisma.knowledgeFile.findFirst({ where: { id: fileId, clientId: client.id, scope: KB_SCOPE }, select: kbSelect }) : null;
  };
  /** The stored file of a dropped source. Links, corrections and study rows have none. */
  const storedFile = (clientId: string, r: Pick<KbRow, "storageKey">) => (r.storageKey.startsWith(`${clientId}/knowledge/`) ? path.join(env.STORAGE_DIR, r.storageKey) : null);

  app.get<{ Params: { id: string } }>("/clients/:id/dm/ai/knowledge", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const [rows, counts, autoLearn] = await Promise.all([
      prisma.knowledgeFile.findMany({ where: kbTop(client.id), select: kbSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1000 }),
      kbCounts(client.id),
      learnAuto(prisma, request.user.agencyId, client.id),
    ]);
    return { sources: rows.map(sourceView), counts, autoLearn };
  });

  /** Use learned answers automatically: what the learner reads in the owner's own DMs is used with no "Use it", and what waits now too, but not what the learner held back for a look. */
  app.put<{ Params: { id: string } }>("/clients/:id/dm/ai/knowledge/auto-learn", async (request, reply) => {
    const { on } = autoLearnSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    return { used: await setLearnAuto(prisma, request.user.agencyId, client.id, on), autoLearn: on };
  });

  /**
   * Dropped files: 1 to 10 a call, DM_AI_FILE_MAX_MB each. What a file is comes from its
   * bytes (kbFileOf), never from its name. Each stored file becomes a row the
   * worker reads (the "knowledge" queue). A file the AI cannot read is refused
   * on its own and the rest of the drop is stored: the answer says which
   * (refused). Too many files, or one over the size cap, refuses the whole
   * call, and nothing of it is kept.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/knowledge/files", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    if (!request.isMultipart()) return reply.status(400).send({ error: "no file uploaded" });
    const dir = path.join(env.STORAGE_DIR, client.id, "knowledge");
    const made: Array<{ id: string; storageKey: string }> = [];
    const refused: Array<{ name: string; error: string }> = [];
    let problem: { status: number; error: string } | null = null;
    // The file being taken in, under a name of our own until its bytes say what it is.
    let drop: string | null = null;
    try {
      await fs.mkdir(dir, { recursive: true });
      for await (const part of request.files({ limits: { fileSize: KB_FILE_MAX + 1, files: KB_FILES_MAX } })) {
        // The name is shown, and stands over the file's text in front of the model: one plain line, no path.
        const name = (path.basename(part.filename ?? "").replace(/[\u0000-\u001f"\\/<>]/g, "").trim() || "file").slice(0, 200);
        drop = path.join(dir, `drop-${randomUUID()}`);
        await pipeline(part.file, createWriteStream(drop));
        const { size } = await fs.stat(drop);
        if (part.file.truncated || size > KB_FILE_MAX) {
          problem = { status: 413, error: KB_TOO_BIG };
          break;
        }
        const is = size ? await kbFileOf(drop) : null;
        if (!is) {
          refused.push({ name, error: size ? KB_UNREADABLE : "This file is empty." });
          await fs.rm(drop, { force: true });
          drop = null;
          continue;
        }
        const row = await prisma.knowledgeFile.create({ data: { clientId: client.id, name, kind: is.kind, storageKey: "pending", status: "processing", scope: KB_SCOPE } });
        // Stored under the row's id, with the ending its bytes gave it: nothing of the name they sent is in the path.
        const storageKey = `${client.id}/knowledge/${row.id}${is.ext}`;
        made.push({ id: row.id, storageKey });
        await fs.rename(drop, path.join(env.STORAGE_DIR, storageKey));
        drop = null;
        await prisma.knowledgeFile.update({ where: { id: row.id }, data: { storageKey } });
      }
    } catch (err) {
      const tooMany = (err as { code?: string } | null)?.code === "FST_FILES_LIMIT";
      const tooBig = (err as { code?: string } | null)?.code === "FST_REQ_FILE_TOO_LARGE";
      if (!tooMany && !tooBig) request.log.error({ err }, "knowledge upload failed");
      problem = tooMany
        ? { status: 413, error: `Add up to ${KB_FILES_MAX} files at a time.` }
        : tooBig
          ? { status: 413, error: KB_TOO_BIG }
          : { status: 500, error: "Something went wrong saving those files. Try again." };
    }
    if (drop) await fs.rm(drop, { force: true });
    if (!problem && !made.length && !refused.length) problem = { status: 400, error: "no file uploaded" };
    if (problem) {
      // Nothing half-made stays: a row on "Reading" with no job behind it would never move.
      for (const m of made) {
        await fs.rm(path.join(env.STORAGE_DIR, m.storageKey), { force: true });
        await prisma.knowledgeFile.deleteMany({ where: { id: m.id } });
      }
      return reply.status(problem.status).send({ error: problem.error });
    }
    // Every file was refused: nothing was stored, and the answer still says why for each.
    if (!made.length) {
      const error = refused.every((r) => r.error === refused[0]!.error) ? refused[0]!.error : "None of these files could be added. The AI reads PDF, PNG, JPG and text files.";
      return reply.status(400).send({ error, files: [], refused });
    }
    for (const m of made) await knowledgeQueue.enqueue("knowledge", { knowledgeFileId: m.id });
    const rows = await prisma.knowledgeFile.findMany({ where: { id: { in: made.map((m) => m.id) } }, select: kbSelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return reply.status(201).send({ files: rows.map(sourceView), refused });
  });

  /**
   * A link: one page, or the whole site. A link someone typed is untrusted,
   * so it is checked here (https, a public host after DNS, never a private
   * site) and the worker checks again on every read. Only the row is made
   * here: the worker reads it (job "responder-read").
   */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/knowledge/links", async (request, reply) => {
    const body = linkSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const link = await readableLink(body.url);
    if ("problem" in link) return reply.status(400).send({ error: link.problem, reason: "bad_link" });
    const sourceUrl = body.whole ? `${link.url.origin}/` : link.url.href;
    const where = { clientId_scope_sourceUrl: { clientId: client.id, scope: KB_SCOPE, sourceUrl } };
    // A page the whole-site read already holds stays under its site.
    if ((await prisma.knowledgeFile.findUnique({ where, select: { parentId: true } }))?.parentId) {
      return reply.status(409).send({ error: "That page is already read with its whole site.", reason: "already_read" });
    }
    // The same link again is the same row, read again. A page can become its whole site; a site row never turns into one page.
    const again = { status: "processing", note: null, ...(body.whole ? { kind: "site" } : {}) };
    const row = await prisma.knowledgeFile.upsert({
      where,
      create: { clientId: client.id, name: sourceUrl.replace(/^https:\/\//, "").replace(/\/$/, "").slice(0, 200), kind: body.whole ? "site" : "page", storageKey: "", scope: KB_SCOPE, sourceUrl, ...again },
      update: again,
      select: kbSelect,
    });
    await knowledgeQueue.enqueue("knowledge", { kind: "responder-read", knowledgeFileId: row.id }, { key: `responder-read:${row.id}` });
    return reply.status(201).send({ source: sourceView(row) });
  });

  /** Read now: a link is read again by the site reader, a dropped file by the file reader. */
  app.post<{ Params: { id: string; fileId: string } }>("/clients/:id/dm/ai/knowledge/:fileId/read", async (request, reply) => {
    const row = await ownedSource(request.params.fileId, request.params.id, request.user.agencyId);
    if (!row) return reply.status(404).send({ error: "source not found" });
    const link = /^https:\/\//i.test(row.sourceUrl ?? "");
    if (!link && !storedFile(request.params.id, row)) return reply.status(400).send({ error: "There is nothing to read again for this source." });
    const fresh = await prisma.knowledgeFile.update({ where: { id: row.id }, data: { status: "processing", note: null }, select: kbSelect });
    await knowledgeQueue.enqueue("knowledge", link ? { kind: "responder-read", knowledgeFileId: row.id } : { knowledgeFileId: row.id }, { key: `responder-read:${row.id}` });
    return { source: sourceView(fresh) };
  });

  /** Use it: a file that disagreed with the website is used anyway, because a person looked at it. */
  app.post<{ Params: { id: string; fileId: string } }>("/clients/:id/dm/ai/knowledge/:fileId/accept", async (request, reply) => {
    const row = await ownedSource(request.params.fileId, request.params.id, request.user.agencyId);
    if (!row) return reply.status(404).send({ error: "source not found" });
    if (row.status === "ready") return { source: sourceView(row) };
    if (row.status !== "review") return reply.status(409).send({ error: "Only a source that needs a look can be accepted." });
    return { source: sourceView(await prisma.knowledgeFile.update({ where: { id: row.id }, data: { status: "ready" }, select: kbSelect })) };
  });

  /**
   * A file the brand sells, or not. Sold (kind "book"): a chat gets a few
   * answers out of it and then its link, and it is never read for a rental
   * question. Not sold: an ordinary file again, read and checked against the
   * website before it is used.
   */
  app.post<{ Params: { id: string; fileId: string } }>("/clients/:id/dm/ai/knowledge/:fileId/book", async (request, reply) => {
    const { book } = bookSchema.parse(request.body ?? {});
    const row = await ownedSource(request.params.fileId, request.params.id, request.user.agencyId);
    if (!row) return reply.status(404).send({ error: "source not found" });
    if (!["pdf", "text", "book"].includes(row.kind) || !storedFile(request.params.id, row)) return reply.status(400).send({ error: "Only a PDF or text file can be a book you sell." });
    if (row.status === "processing") return reply.status(409).send({ error: "This file is still being read. Try again in a moment." });
    if (book === (row.kind === "book")) return { source: sourceView(row) };
    // The text a sold book already has is used as it is: nothing in it is compared with the website.
    const read = !book || row.status === "failed";
    const kind = book ? "book" : /\.pdf$/i.test(row.storageKey) ? "pdf" : "text";
    // fetchedAt says a person or a first read already placed it, so the reader does not call it a book again.
    const fresh = await prisma.knowledgeFile.update({ where: { id: row.id }, data: { kind, note: null, status: read ? "processing" : "ready", fetchedAt: row.fetchedAt ?? new Date() }, select: kbSelect });
    if (read) await knowledgeQueue.enqueue("knowledge", { knowledgeFileId: row.id }, { key: `responder-read:${row.id}` });
    return { source: sourceView(fresh) };
  });

  /**
   * Remove: the row, the pages read through it (the database removes them
   * with it) and its stored file. A removed correction is forgotten, and one the
   * learner offered from the DMs is not offered again. A row
   * that would come back, or could not be added back (KB_KEPT), is refused
   * with the sentence the list already shows for it.
   */
  app.delete<{ Params: { id: string; fileId: string } }>("/clients/:id/dm/ai/knowledge/:fileId", async (request, reply) => {
    const row = await ownedSource(request.params.fileId, request.params.id, request.user.agencyId);
    if (!row) return reply.status(404).send({ error: "source not found" });
    if (KB_KEPT[row.kind]) return reply.status(400).send({ error: KB_KEPT[row.kind], reason: "not_removable" });
    if (row.sourceUrl?.startsWith("learn:")) {
      const lesson = await prisma.knowledgeFile.findUnique({ where: { id: row.id }, select: { extractedText: true } });
      if (lesson) await forgetLesson(prisma, request.user.agencyId, request.params.id, lesson.extractedText);
    }
    await prisma.knowledgeFile.delete({ where: { id: row.id } });
    const file = storedFile(request.params.id, row);
    if (file) await fs.rm(file, { force: true });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Metrics
  // -------------------------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: { range?: string; accounts?: string } }>("/clients/:id/dm/metrics", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const now = new Date();
    const range: DmMetricRange = (DM_METRIC_RANGES as readonly string[]).includes(request.query.range ?? "") ? (request.query.range as DmMetricRange) : "7";
    const socials = await dmSocialAccounts(client.id, INBOX_PLATFORMS);
    const pick = (request.query.accounts ?? "").split(",").filter(Boolean);
    const chosen = pick.length ? socials.filter((s) => pick.includes(s.id)) : socials;
    const dmIds = chosen.map((s) => s.dmAccount?.id).filter((x): x is string => !!x);
    const w = dmMetricsWindow(range, now);
    // ponytail: rows capped per query; a daily rollup table if a brand ever outgrows them.
    const CAP = 50000;
    const [messages, zernioThreads, contacts, runs, threads, drafts, automations] = await Promise.all([
      prisma.dmMessage.findMany({
        where: { thread: { dmAccountId: { in: dmIds } }, sentAt: { gte: w.earliest } },
        select: { sentAt: true, direction: true, status: true, threadId: true, attachments: true, thread: { select: { contact: { select: { externalId: true } } } } },
        orderBy: { sentAt: "asc" },
        take: CAP,
      }),
      prisma.dmThread.findMany({ where: { dmAccountId: { in: dmIds }, source: "zernio", lastMessageAt: { gte: w.earliest } }, select: { id: true, lastMessageAt: true }, take: CAP }),
      prisma.dmContact.findMany({ where: { dmAccountId: { in: dmIds }, createdAt: { gte: w.earliest } }, select: { createdAt: true }, take: CAP }),
      prisma.dmAutomationRun.findMany({
        where: { dmAccountId: { in: dmIds }, test: false, createdAt: { gte: w.earliest } },
        select: { createdAt: true, sentAt: true, status: true, trigger: true, automationId: true, contactExternalId: true, clicks: true, reason: true },
        take: CAP,
      }),
      prisma.dmThread.findMany({
        where: { dmAccountId: { in: dmIds }, createdAt: { gte: w.from } },
        select: { id: true, createdAt: true, dmAccount: { select: { platform: true } }, contact: { select: { externalId: true } } },
        take: CAP,
      }),
      prisma.dmAiDraft.findMany({ where: { dmAccountId: { in: dmIds }, kind: { not: "like" }, createdAt: { gte: w.from } }, select: { createdAt: true, status: true, kind: true, sentHow: true, costCents: true }, take: CAP }),
      prisma.dmAutomation.findMany({ where: { clientId: client.id }, select: { id: true, name: true, status: true } }),
    ]);
    // A thread's first message says what started it, when it is one we hold.
    const firstIn = new Map<string, string | null>();
    for (const m of messages) {
      if (m.direction !== "in" || firstIn.has(m.threadId)) continue;
      const types = (Array.isArray(m.attachments) ? m.attachments : []).map((p) => (p as { type?: string } | null)?.type);
      firstIn.set(m.threadId, types.includes("story_reply") ? "story_reply" : types.includes("story_mention") ? "story_mention" : "dm");
    }
    const view = computeDmMetrics({
      now,
      range,
      messages: messages.map((m) => ({ at: m.sentAt, dir: m.direction === "out" ? "out" : "in", contact: m.thread.contact.externalId, failed: m.status === "failed" })),
      zernioThreads: zernioThreads.map((t) => ({ id: t.id, at: t.lastMessageAt! })),
      contacts: contacts.map((c) => ({ at: c.createdAt })),
      runs: runs.map((r) => ({ at: r.createdAt, sentAt: r.sentAt, status: r.status, trigger: r.trigger, automationId: r.automationId, contact: r.contactExternalId, clicks: r.clicks, reason: r.reason })),
      threads: threads.map((t) => ({
        createdAt: t.createdAt,
        platform: dmPlatformOf(t.dmAccount.platform),
        contact: t.contact.externalId,
        firstKind: (firstIn.get(t.id) ?? null) as "story_reply" | "story_mention" | "dm" | null,
      })),
      drafts: drafts.map((d) => ({ at: d.createdAt, status: d.status, kind: d.kind, sentHow: d.sentHow, costCents: d.costCents })),
      automations,
    });
    return {
      ...view,
      accounts: socials.map((s) => ({ accountId: s.id, platform: dmPlatformOf(s.platform), handle: s.handle, transport: transportOf(s), chosen: chosen.includes(s) })),
      partial: chosen.some((s) => transportOf(s) === "zernio"),
    };
  });

  // -------------------------------------------------------------------------
  // The Workflows rail's counts
  // -------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/clients/:id/dm/summary", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const scope = { dmAccount: { clientId: client.id } };
    const [unread, live, contacts, ai, drive, rules] = await Promise.all([
      prisma.dmThread.aggregate({ where: scope, _sum: { unread: true } }),
      prisma.dmAutomation.count({ where: { clientId: client.id, status: "live", deletedAt: null } }),
      prisma.dmContact.count({ where: scope }),
      prisma.dmAiSettings.findMany({ where: { enabled: true, dmAccount: { clientId: client.id } }, select: { mode: true } }),
      prisma.client.findUnique({ where: { id: client.id }, select: { driveSource: true } }),
      prisma.workflow.count({ where: { clientId: client.id } }),
    ]);
    const run = driveRunState(readDriveSource(drive?.driveSource));
    return {
      unread: unread._sum.unread ?? 0,
      liveAutomations: live,
      contacts,
      ai: { on: ai.length, autopilot: ai.filter((a) => a.mode === "autopilot").length },
      autoPost: { tone: run.tone, label: run.tone === "off" ? "Off" : run.text.split(".")[0]! },
      fanoutRules: rules,
    };
  });

}
