import Anthropic from "@anthropic-ai/sdk";
import { decryptSecret, getPrisma, Prisma, publishDmEvent, tiktokThreadState, type DmAccount, type DmAiDraft } from "@toreroflow/db";
import {
  costCents,
  DM_AI_DECISION_SCHEMA,
  DM_AI_HISTORY,
  DM_AI_QUIET_MS,
  DM_WINDOW_MS,
  dmAiBrandOf,
  dmAiChannelOf,
  dmAiDelayMs,
  dmAiNoDraft,
  dmAiNoSend,
  dmAiSettingsOf,
  dmAiTranscript,
  dmAiTurn,
  dmPlatformOf,
  DM_AI_OPT_OUT_WHY,
  TIKTOK_DM,
  tiktokSendError,
  tiktokWindow,
  type DmAiContext,
  type DmAiLine,
  type DmAiSettings,
  type DmStage,
} from "@toreroflow/core";
import { igSend, igTyping, InstagramError, previewOf, ZernioError, ZernioProvider } from "@toreroflow/publishers";
import { markRevoked } from "./dm";
import { env } from "./env";

/**
 * AI replies, the worker half (F5): when a native Instagram chat goes quiet,
 * write a reply with Claude from the chat and the account's notes; leave it as
 * a draft for the Inbox composer, or, on an account a person switched to
 * autopilot, send it after the reply delay with the typing dots.
 *
 * OFF until a person turns it on (dmAiSettingsOf of no row is off). Every
 * send re-checks the gates at send time (core dmAiNoSend): the agency kill
 * switch, the 24h window, a paused or handed-off chat, a reply by the team in
 * the meantime, quiet hours and the daily cap. A handoff rule match stops it
 * before any model is asked. Messenger and Instagram read through Zernio are
 * never written for unprompted and never sent by the AI: a person asks for a
 * draft there, and sends it. One draft per inbound message (unique), so a
 * retry or a second tick never writes or sends twice.
 *
 * TikTok (TT1) goes through Zernio and is answered on its own like native
 * Instagram, inside TikTok's rules: 10 replies within 48 hours of their last
 * message, read fresh from Zernio before every send, and only messages that
 * came after AI replies were turned on (enabledAt), never the history the
 * first sync pulled in. Each bubble goes with an Idempotency-Key of its draft
 * and position, so a retried send is replayed by Zernio, not sent twice.
 */

const prisma = getPrisma();
const DAY = 24 * 3600_000;
/** The agency kill switch for AI sending, an AppSetting row (value { at, by }). */
export const DM_AI_KILL_KEY = "dm_ai_kill";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);
const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface AiWritten {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  refused: boolean;
}
/** apiKey: the brand's own Claude key; without one the agency's ANTHROPIC_API_KEY. */
export type AiWriter = (system: string, user: string, apiKey?: string) => Promise<AiWritten>;

/** The model the repo writes captions and ideas with (SUGGESTIONS_MODEL). */
async function claude(system: string, user: string, apiKey?: string): Promise<AiWritten> {
  const key = apiKey || env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set, so the AI cannot write replies.");
  const r = await new Anthropic({ apiKey: key }).messages.create({
    model: env.COPY_MODEL,
    max_tokens: 2048,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: { type: "json_schema", schema: DM_AI_DECISION_SCHEMA } },
    system,
    messages: [{ role: "user", content: user }],
  });
  const block = r.content.find((b) => b.type === "text");
  return {
    text: block?.type === "text" ? block.text : "",
    model: r.model,
    inputTokens: r.usage.input_tokens,
    outputTokens: r.usage.output_tokens,
    refused: r.stop_reason === "refusal",
  };
}
let writer: AiWriter = claude;
/** The check swaps the model for a script. */
export const setAiWriter = (w: AiWriter): void => {
  writer = w;
};
/** And the pauses for nothing. */
let pause = sleep;
export const setAiPause = (p: (ms: number) => Promise<void>): void => {
  pause = p;
};

function tokenOf(a: Pick<DmAccount, "accessTokenEnc" | "status" | "transport">): string | null {
  if (a.transport !== "native" || a.status !== "active" || !a.accessTokenEnc) return null;
  try {
    return decryptSecret(a.accessTokenEnc);
  } catch {
    return null;
  }
}

export async function killedAt(agencyId: string): Promise<Date | null> {
  const row = await prisma.appSetting.findUnique({ where: { agencyId_key: { agencyId, key: DM_AI_KILL_KEY } } });
  const at = (row?.value as { at?: string } | null)?.at;
  return at ? new Date(at) : null;
}

const threadInclude = {
  contact: { include: { tags: { include: { tag: { select: { name: true } } } } } },
  dmAccount: {
    include: {
      aiSettings: true,
      client: { select: { name: true, agencyId: true, providerProfileId: true, dmAiBrand: true } },
      socialAccount: { select: { handle: true, providerAccountId: true } },
    },
  },
} satisfies Prisma.DmThreadInclude;
type ThreadRow = Prisma.DmThreadGetPayload<{ include: typeof threadInclude }>;

const isFriend = (t: ThreadRow) => t.contact.tags.some((x) => x.tag.name.trim().toLowerCase() === "friend");
const sentToday = (dmAccountId: string, now: Date) =>
  prisma.dmAiDraft.count({ where: { dmAccountId, status: "sent", sentHow: "auto", sentAt: { gt: new Date(now.getTime() - DAY) } } });

/** TikTok live state for the gates: the window from Zernio's newest messages, not the stored row. */
type TikTokLive = { lastInboundAt: Date | null; lastDirection: "in" | "out" | null; repliesLeft: number };

async function contextOf(t: ThreadRow, settings: DmAiSettings, now: Date, forExternalId: string | null, live?: TikTokLive): Promise<DmAiContext> {
  const a = t.dmAccount;
  const platform = dmPlatformOf(a.platform);
  const lastInboundAt = live ? (live.lastInboundAt ?? t.lastInboundAt) : t.lastInboundAt;
  const answered = forExternalId
    ? await prisma.dmAutomationRun.findFirst({
        where: { dmAccountId: a.id, eventKey: `message:${forExternalId}`, status: { in: ["sent", "queued", "gated", "dry_run"] } },
        select: { id: true },
      })
    : null;
  return {
    now,
    settings,
    killed: !!(await killedAt(a.client.agencyId)),
    platform,
    native: !!tokenOf(a),
    ...(platform === "tiktok"
      ? {
          zernio: !!zernio() && !!a.socialAccount.providerAccountId && !!t.externalId,
          enabledAt: a.aiSettings?.enabledAt ?? null,
          repliesLeft: live?.repliesLeft ?? TIKTOK_DM.maxReplies,
        }
      : {}),
    thread: {
      status: t.status,
      pausedAt: t.pausedAt,
      aiOff: t.aiOff,
      aiHandoffAt: t.aiHandoffAt,
      aiPausedUntil: t.aiPausedUntil,
      lastDirection: live?.lastDirection ?? t.lastDirection,
      lastInboundAt,
      windowEndsAt: platform === "tiktok" ? (lastInboundAt ? new Date(lastInboundAt.getTime() + TIKTOK_DM.windowMs) : null) : t.windowEndsAt,
    },
    friend: isFriend(t),
    automationAnswered: !!answered,
    sentToday: await sentToday(a.id, now),
    timezone: env.BUSINESS_TIMEZONE,
  };
}

/**
 * The automated-assistant line goes first when no AI reply was ever sent in
 * this chat, or when the team wrote more than a minute after the last one (a
 * person took over, and now it is automated again).
 */
async function needsDisclosure(threadId: string): Promise<boolean> {
  const last = await prisma.dmAiDraft.findFirst({ where: { threadId, status: "sent", sentAt: { not: null } }, orderBy: { sentAt: "desc" }, select: { sentAt: true, bubbles: true } });
  if (!last?.sentAt) return true;
  // A person took over: an outbound message after that AI send that is not one of its own bubbles (a busy tick can store them late).
  const team = await prisma.dmMessage.findFirst({
    where: { threadId, direction: "out", sentAt: { gt: new Date(last.sentAt.getTime() + 60_000) }, NOT: { text: { in: last.bubbles } } },
    select: { id: true },
  });
  return !!team;
}

const kindsOf = (attachments: Prisma.JsonValue): string[] =>
  (Array.isArray(attachments) ? attachments : []).map((p) => String((p as { type?: string } | null)?.type ?? "attachment"));

let zernioClient: ZernioProvider | null | undefined;
function zernio(): ZernioProvider | null {
  if (zernioClient === undefined) {
    zernioClient = env.PUBLISH_PROVIDER === "zernio" && env.PUBLISH_PROVIDER_API_KEY ? new ZernioProvider(env.PUBLISH_PROVIDER_API_KEY) : null;
  }
  return zernioClient;
}
/** The check swaps Zernio for a fake. */
export const setAiZernio = (z: ZernioProvider | null): void => {
  zernioClient = z;
};

/** The chat as the model reads it, the message the reply answers, and (TikTok) our replies since it. */
async function chatOf(
  t: ThreadRow,
  now: Date,
): Promise<{ lines: DmAiLine[]; lastIn: { id: string; text: string | null; at: Date } | null; live?: TikTokLive } | { error: string }> {
  if (t.source === "native") {
    const rows = await prisma.dmMessage.findMany({
      where: { threadId: t.id, unsentAt: null, status: "sent" },
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      take: DM_AI_HISTORY,
    });
    rows.reverse();
    const last = [...rows].reverse().find((m) => m.direction === "in");
    return {
      lines: rows.map((m) => ({ direction: m.direction === "out" ? "out" : "in", text: m.text, kinds: kindsOf(m.attachments) })),
      lastIn: last ? { id: last.externalId, text: last.text, at: last.sentAt } : null,
    };
  }
  // Zernio (Messenger, and Instagram before the Meta app connect): read live, never stored.
  const z = zernio();
  const providerAccountId = t.dmAccount.socialAccount.providerAccountId;
  if (!z || !t.externalId || !providerAccountId) return { error: "Zernio cannot read this conversation right now" };
  const messages = await z.conversationMessages(t.externalId, providerAccountId, DM_AI_HISTORY);
  const sorted = [...messages].sort((a, b) => Date.parse(a.createdAt ?? "") - Date.parse(b.createdAt ?? ""));
  const last = [...sorted].reverse().find((m) => m.direction === "incoming");
  const lastAt = last?.createdAt ? new Date(last.createdAt) : null;
  const lines: DmAiLine[] = sorted.map((m) => ({ direction: m.direction === "outgoing" ? "out" : "in", text: m.message || null, kinds: m.attachments.map((x) => x.type ?? "attachment") }));
  if (t.dmAccount.platform === "tiktok") {
    // TikTok (TT1): 10 replies within 48 hours of their last message.
    const state = tiktokThreadState(sorted);
    const w = tiktokWindow(state.lastInboundAt, state.outSince, now);
    if (!last || !lastAt) return { error: "They have not written yet, so there is nothing to answer" };
    if (!w.open) return { error: w.reason === "cap" ? "TikTok's 10 replies are used until they write again" : "The 48 hour TikTok reply window closed" };
    return { lines, lastIn: { id: last.id, text: last.message || null, at: lastAt }, live: { lastInboundAt: state.lastInboundAt, lastDirection: state.lastDirection, repliesLeft: w.left } };
  }
  // Messenger only takes a reply inside the 24h window too: no draft for a closed one.
  if (!last || !lastAt || now.getTime() - lastAt.getTime() >= DM_WINDOW_MS) return { error: "The 24 hour reply window closed" };
  return { lines, lastIn: { id: last.id, text: last.message || null, at: lastAt } };
}

/**
 * Writes one reply for a chat. auto: the worker's own, only where
 * dmAiNoDraft allows. request: a person pressed "Draft with AI" in the Inbox
 * (any account with AI replies on, the window open). Returns the draft, or
 * null when nothing was written.
 */
export async function draftThread(threadId: string, origin: "auto" | "request", now = new Date(), by: string | null = null): Promise<DmAiDraft | null> {
  const t = await prisma.dmThread.findUnique({ where: { id: threadId }, include: threadInclude });
  if (!t) return null;
  const settings = dmAiSettingsOf(t.dmAccount.aiSettings as unknown as Record<string, unknown> | null);
  if (!settings.enabled) return null;

  let chat: Awaited<ReturnType<typeof chatOf>>;
  try {
    chat = await chatOf(t, now);
  } catch (e) {
    chat = { error: `Could not read the chat: ${msg(e)}` };
  }
  const lastId = "error" in chat ? null : (chat.lastIn?.id ?? null);
  if (origin === "auto") {
    if (!lastId) return null;
    if (dmAiNoDraft(await contextOf(t, settings, now, lastId, "error" in chat ? undefined : chat.live))) return null;
  }
  // One row per inbound message claims the work; a person's request is its own row.
  const forExternalId = origin === "request" ? `${lastId ?? "none"}#request:${now.getTime()}` : lastId!;
  let draft: DmAiDraft;
  try {
    draft = await prisma.dmAiDraft.create({
      data: { dmAccountId: t.dmAccountId, threadId: t.id, forExternalId, status: "writing", origin, sentByUserId: origin === "request" ? by : null },
    });
  } catch (e) {
    if (isUniqueViolation(e)) return null;
    throw e;
  }
  const finish = (data: Prisma.DmAiDraftUpdateInput) => prisma.dmAiDraft.update({ where: { id: draft.id }, data });

  if ("error" in chat) return finish({ status: "failed", reason: chat.error });
  if (!chat.lastIn) return finish({ status: "failed", reason: "They have not written yet, so there is nothing to answer" });
  if (origin === "request" && t.source === "native" && (!t.windowEndsAt || t.windowEndsAt <= now)) {
    return finish({ status: "failed", reason: "The 24 hour reply window closed" });
  }

  // Core dmAiTurn, the same steps as Try a test message: an opt-out, a handoff
  // rule or a live source it depends on that cannot be read stops it before the
  // model; then the model, the agency-name guard and the automated-assistant line.
  const turn = await dmAiTurn({
    clientId: t.dmAccount.clientId,
    brandName: t.dmAccount.client.name,
    handle: t.dmAccount.socialAccount.handle,
    channel: dmAiChannelOf(dmPlatformOf(t.dmAccount.platform)),
    settings,
    brand: dmAiBrandOf(t.dmAccount.client.dmAiBrand as unknown as Record<string, unknown> | null, decryptSecret),
    text: chat.lastIn.text,
    transcript: dmAiTranscript(t.contact.displayName ?? t.contact.handle, chat.lines),
    now,
    timeZone: env.BUSINESS_TIMEZONE,
    rules: origin === "auto",
    stage: t.contact.stage as DmStage,
    write: writer,
    needsDisclosure: () => needsDisclosure(t.id),
  }).catch((e: unknown) => ({ step: "error" as const, reason: msg(e) }));
  if (turn.step === "error") return finish({ status: "failed", reason: turn.reason });
  // They asked not to be messaged: the AI and the DM automations stop in this chat.
  if (turn.step === "optout") {
    await prisma.dmThread.update({ where: { id: t.id }, data: { aiOff: true, pausedAt: now } });
    await prisma.dmAiDraft.updateMany({ where: { threadId: t.id, status: "queued" }, data: { status: "discarded", reason: DM_AI_OPT_OUT_WHY } });
    return finish({ status: "skipped", reason: "Asked not to be messaged: AI and auto replies are off in this chat" });
  }
  // A handoff rule, or a source it needs is down: the team takes it, before the model sees a word.
  if (turn.step !== "model") {
    if (origin === "auto") await prisma.dmThread.update({ where: { id: t.id }, data: { aiHandoffAt: now, aiHandoffReason: turn.reason } });
    return finish({ status: "handoff", reason: turn.reason });
  }
  const w = turn.written;
  const spend = { model: w.model, inputTokens: w.inputTokens, outputTokens: w.outputTokens, costCents: costCents(w.inputTokens, w.outputTokens) };
  const d = turn.decision;

  if (d.action === "stop") return finish({ ...spend, status: "skipped", note: d.note || null, stage: d.stage, reason: d.reason ? `No reply needed: ${d.reason}` : "No reply needed" });
  if (d.action === "handoff") {
    if (origin === "auto") await prisma.dmThread.update({ where: { id: t.id }, data: { aiHandoffAt: now, aiHandoffReason: d.reason.slice(0, 120) } });
    return finish({ ...spend, status: "handoff", note: d.note || null, stage: d.stage, reason: d.reason });
  }
  // A reply. Autopilot queues it behind the delay; everything else waits for a person.
  const autopilot = origin === "auto" && settings.mode === "autopilot";
  return finish({
    ...spend,
    status: autopilot ? "queued" : "draft",
    bubbles: d.bubbles,
    note: d.note || null,
    stage: d.stage,
    reason: d.reason || null,
    sendAt: autopilot ? new Date(now.getTime() + dmAiDelayMs(settings)) : null,
  });
}

/** Autopilot replies whose delay has passed: re-checked now, then sent with the typing dots. */
export async function sendDueDrafts(now = new Date()): Promise<number> {
  const due = await prisma.dmAiDraft.findMany({ where: { status: "queued", sendAt: { lte: now } }, orderBy: { sendAt: "asc" }, take: 20, select: { id: true } });
  let sent = 0;
  for (const { id } of due) {
    // The lease: another tick seeing it now skips it.
    const took = await prisma.dmAiDraft.updateMany({ where: { id, status: "queued" }, data: { status: "sending" } });
    if (!took.count) continue;
    const d = await prisma.dmAiDraft.findUniqueOrThrow({ where: { id } });
    const t = await prisma.dmThread.findUnique({ where: { id: d.threadId }, include: threadInclude });
    if (!t) continue;
    const settings = dmAiSettingsOf(t.dmAccount.aiSettings as unknown as Record<string, unknown> | null);
    const finish = (data: Prisma.DmAiDraftUpdateInput) => prisma.dmAiDraft.update({ where: { id }, data });
    if (t.dmAccount.platform === "tiktok") {
      if (await sendTikTok(t, d, settings, now, finish)) sent++;
      continue;
    }
    // They wrote again while it waited: this answer is stale; the next tick writes a fresh one.
    const newest = await prisma.dmMessage.findFirst({ where: { threadId: t.id, direction: "in" }, orderBy: [{ sentAt: "desc" }, { id: "desc" }], select: { externalId: true } });
    if (newest && newest.externalId !== d.forExternalId) {
      await finish({ status: "discarded", reason: "They wrote again before it went out" });
      continue;
    }
    const block = dmAiNoSend(await contextOf(t, settings, now, null));
    if (block) {
      await finish({ status: block.keep === "draft" ? "draft" : "skipped", reason: block.reason, sendAt: null });
      continue;
    }
    const token = tokenOf(t.dmAccount)!;
    const recipientId = t.contact.externalId;
    const mids: string[] = [];
    try {
      for (const [k, text] of d.bubbles.entries()) {
        if (settings.typing) {
          await igTyping(token, recipientId).catch(() => undefined);
          // About as long as a person takes to type it, at most 4 seconds a bubble.
          await pause(Math.min(4000, 600 + text.length * 35));
        } else if (k) await pause(800);
        const mid = await igSend(token, { recipientId, text });
        mids.push(mid);
        const at = new Date();
        await prisma.dmMessage.upsert({
          where: { threadId_externalId: { threadId: t.id, externalId: mid } },
          create: { threadId: t.id, externalId: mid, direction: "out", text, status: "sent", sentAt: at },
          update: {},
        });
      }
    } catch (e) {
      if (e instanceof InstagramError && e.tokenInvalid) await markRevoked(t.dmAccount, e.message);
      const windowClosed = e instanceof InstagramError && e.windowClosed;
      await finish({
        status: mids.length ? "sent" : windowClosed ? "skipped" : "failed",
        sentHow: mids.length ? "auto" : null,
        sentAt: mids.length ? now : null,
        messageExternalId: mids[0] ?? null,
        reason: `${mids.length ? `Sent ${mids.length} of ${d.bubbles.length}: ` : ""}${msg(e)}`,
      });
      continue;
    }
    const last = d.bubbles[d.bubbles.length - 1] ?? "";
    await prisma.dmThread.update({
      where: { id: t.id },
      data: { lastMessageAt: new Date(), lastPreview: previewOf(last, []), lastDirection: "out" },
    });
    await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "out" });
    if (d.stage && d.stage !== t.contact.stage) await prisma.dmContact.update({ where: { id: t.contactId }, data: { stage: d.stage } });
    await finish({ status: "sent", sentHow: "auto", sentAt: now, messageExternalId: mids[0] ?? null, reason: null });
    sent++;
  }
  return sent;
}

/**
 * One due TikTok draft (TT1), already leased ("sending"). The chat is read
 * fresh from Zernio first: a newer message from them makes it stale, and the
 * window and the 10 replies are counted from what TikTok holds now, replies
 * sent in the TikTok app included. All its bubbles must fit in what is left,
 * or it stays a draft for a person. True when it went out.
 */
async function sendTikTok(
  t: ThreadRow,
  d: DmAiDraft,
  settings: DmAiSettings,
  now: Date,
  finish: (data: Prisma.DmAiDraftUpdateInput) => Promise<unknown>,
): Promise<boolean> {
  const z = zernio();
  const accountId = t.dmAccount.socialAccount.providerAccountId;
  if (!z || !accountId || !t.externalId) {
    await finish({ status: "draft", reason: "Zernio cannot reach this TikTok chat: left as a draft", sendAt: null });
    return false;
  }
  let messages: Awaited<ReturnType<ZernioProvider["conversationMessages"]>>;
  try {
    messages = await z.conversationMessages(t.externalId, accountId, 50);
  } catch (e) {
    await finish({ status: "draft", reason: "Could not read the TikTok chat before sending: left as a draft", sendAt: null });
    console.error("[ai] tiktok read", t.id, msg(e));
    return false;
  }
  const newestIn = [...messages].filter((m) => m.direction === "incoming").sort((a, b) => Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? ""))[0];
  if (newestIn && newestIn.id !== d.forExternalId) {
    await finish({ status: "discarded", reason: "They wrote again before it went out" });
    return false;
  }
  const state = tiktokThreadState(messages);
  const w = tiktokWindow(state.lastInboundAt, state.outSince, now);
  const block = dmAiNoSend(await contextOf(t, settings, now, null, { lastInboundAt: state.lastInboundAt, lastDirection: state.lastDirection, repliesLeft: w.left }));
  if (block) {
    await finish({ status: block.keep === "draft" ? "draft" : "skipped", reason: block.reason, sendAt: null });
    return false;
  }
  if (w.left < d.bubbles.length) {
    await finish({ status: "draft", reason: `Only ${w.left} of TikTok's 10 replies left: left as a draft`, sendAt: null });
    return false;
  }
  const ids: string[] = [];
  try {
    for (const [k, text] of d.bubbles.entries()) {
      if (k) await pause(800);
      // Same draft, same bubble, same key: a retry after a crash is replayed by Zernio, never sent twice.
      const r = await z.sendMessage(t.externalId, { accountId, message: text.slice(0, TIKTOK_DM.textMax) }, { idempotencyKey: `tf-ai-${d.id}-${k}` });
      ids.push(r.messageId ?? `${d.id}:${k}`);
    }
  } catch (e) {
    const why = e instanceof ZernioError ? tiktokSendError(e).error : msg(e);
    await finish({
      status: ids.length ? "sent" : "failed",
      sentHow: ids.length ? "auto" : null,
      sentAt: ids.length ? now : null,
      messageExternalId: ids[0] ?? null,
      reason: `${ids.length ? `Sent ${ids.length} of ${d.bubbles.length}: ` : ""}${why}`,
    });
    return false;
  }
  const last = d.bubbles[d.bubbles.length - 1] ?? "";
  await prisma.dmThread.update({ where: { id: t.id }, data: { lastMessageAt: new Date(), lastPreview: previewOf(last, []), lastDirection: "out" } });
  await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "out" });
  if (d.stage && d.stage !== t.contact.stage) await prisma.dmContact.update({ where: { id: t.contactId }, data: { stage: d.stage } });
  await finish({ status: "sent", sentHow: "auto", sentAt: now, messageExternalId: ids[0] ?? null, reason: null });
  return true;
}

/** Native Instagram chats that went quiet on accounts with AI replies on. */
export async function draftQuietThreads(now = new Date()): Promise<number> {
  const threads = await prisma.dmThread.findMany({
    where: {
      source: "native",
      lastDirection: "in",
      status: { not: "done" },
      pausedAt: null,
      aiOff: false,
      aiHandoffAt: null,
      lastInboundAt: { lte: new Date(now.getTime() - DM_AI_QUIET_MS), gt: new Date(now.getTime() - DM_WINDOW_MS) },
      windowEndsAt: { gt: now },
      OR: [{ aiPausedUntil: null }, { aiPausedUntil: { lte: now } }],
      dmAccount: { transport: "native", status: "active", platform: "instagram", aiSettings: { is: { enabled: true } } },
    },
    orderBy: { lastInboundAt: "asc" },
    take: 25,
    select: { id: true },
  });
  // TikTok through Zernio (TT1): the same quiet chats inside its 48 hour window, and only
  // messages after AI replies were turned on (draftThread checks enabledAt; this narrows the read).
  const tiktok = await prisma.dmThread.findMany({
    where: {
      source: "zernio",
      externalId: { not: null },
      lastDirection: "in",
      status: { not: "done" },
      pausedAt: null,
      aiOff: false,
      aiHandoffAt: null,
      lastInboundAt: { lte: new Date(now.getTime() - DM_AI_QUIET_MS), gt: new Date(now.getTime() - TIKTOK_DM.windowMs) },
      windowEndsAt: { gt: now },
      OR: [{ aiPausedUntil: null }, { aiPausedUntil: { lte: now } }],
      dmAccount: { platform: "tiktok", aiSettings: { is: { enabled: true, enabledAt: { not: null } } } },
    },
    orderBy: { lastInboundAt: "asc" },
    take: 25,
    select: { id: true, lastInboundAt: true, dmAccount: { select: { aiSettings: { select: { enabledAt: true } } } } },
  });
  for (const t of tiktok) {
    const on = t.dmAccount.aiSettings?.enabledAt;
    if (on && t.lastInboundAt && t.lastInboundAt > on) threads.push({ id: t.id });
  }
  let n = 0;
  for (const t of threads) {
    try {
      if (await draftThread(t.id, "auto", now)) n++;
    } catch (e) {
      console.error("[ai] draft", t.id, msg(e));
    }
  }
  return n;
}

/** One beat: send what is due first (it is older), then write for chats that went quiet. */
export async function aiTick(now = new Date()): Promise<void> {
  await sendDueDrafts(now);
  await draftQuietThreads(now);
}
