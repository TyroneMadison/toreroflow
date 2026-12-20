import Anthropic from "@anthropic-ai/sdk";
import { decryptSecret, dmAiWriter, getPrisma, Prisma, publishDmEvent, tiktokThreadState, type DmAccount, type DmAiDraft } from "@toreroflow/db";
import {
  DM_AI_HISTORY,
  DM_AI_NO_REPLY,
  DM_AI_QUIET_MS,
  DM_WINDOW_MS,
  dmAiBrandOf,
  dmAiChannelOf,
  dmAiCostCents,
  dmAiDelayMs,
  dmAiNoDraft,
  dmAiNoSend,
  dmAiOptOut,
  dmAiSettingsOf,
  dmAiTurn,
  dmPlatformOf,
  DM_AI_OPT_OUT_WHY,
  TIKTOK_DM,
  tiktokSendError,
  tiktokWindow,
  type DmAiContext,
  type DmAiFacts,
  type DmAiLabel,
  type DmAiLine,
  type DmAiPrompt,
  type DmAiSettings,
  type DmAiWritten,
  type DmStage,
} from "@toreroflow/core";
import { igSend, igTyping, InstagramError, previewOf, ZernioError, ZernioProvider } from "@toreroflow/publishers";
import { markRevoked } from "./dm";
import { env } from "./env";

/**
 * AI replies, the worker half (F5): when a native Instagram chat goes quiet,
 * write a reply with Claude from the chat and the account's notes; leave it as
 * a draft for the Inbox composer, or, on an account a person switched to
 * autopilot, send it 47.5 s after their message with the typing dots.
 *
 * OFF until a person turns it on (dmAiSettingsOf of no row is off). Every
 * send re-checks the gates at send time (core dmAiNoSend): the agency kill
 * switch, the 24h window, a paused or handed-off chat, a reply by the team in
 * the meantime, quiet hours and the daily cap. Core dmAiTurn gives back one
 * decision: reply, thanks, handoff (a person takes over; on native Instagram
 * the chat first gets one holding line) or ignore (nothing is sent). A chat it
 * cannot place is skipped, never handed off. Messenger and Instagram read
 * through Zernio are never written for unprompted and never sent by the AI: a person asks for a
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

/** apiKey: the brand's own Claude key; without one the agency's ANTHROPIC_API_KEY. */
export type AiWriter = (prompt: DmAiPrompt, apiKey?: string) => Promise<DmAiWritten>;

/** The same Claude call as Try a test message (db dmAiWriter), on DM_AI_MODEL. */
let writer: AiWriter = dmAiWriter(Anthropic, env);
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
  // What the AI itself sent here. Any other outgoing line was typed by a person: it stands, and the model is told so.
  const sentByAi = await prisma.dmAiDraft.findMany({ where: { threadId: t.id, status: "sent", sentHow: "auto" }, orderBy: { sentAt: "desc" }, take: DM_AI_HISTORY, select: { bubbles: true } });
  const ours = new Set(sentByAi.flatMap((d) => d.bubbles));
  if (t.source === "native") {
    const rows = await prisma.dmMessage.findMany({
      where: { threadId: t.id, unsentAt: null, status: "sent" },
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      take: DM_AI_HISTORY,
    });
    rows.reverse();
    const last = [...rows].reverse().find((m) => m.direction === "in");
    return {
      // A voice note is read as its words, once they are stored.
      lines: rows.map((m) => ({
        direction: m.direction === "out" ? "out" : "in",
        text: m.text || m.transcript,
        kinds: kindsOf(m.attachments),
        owner: m.direction === "out" && !ours.has(m.text ?? ""),
        voice: !m.text && !!m.transcript,
      })),
      lastIn: last ? { id: last.externalId, text: last.text || last.transcript, at: last.sentAt } : null,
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
  const lines: DmAiLine[] = sorted.map((m) => ({
    direction: m.direction === "outgoing" ? "out" : "in",
    text: m.message || null,
    kinds: m.attachments.map((x) => x.type ?? "attachment"),
    owner: m.direction === "outgoing" && !ours.has(m.message ?? ""),
  }));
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

/** The Claude key that writes for this brand cannot be used: said once where the operator looks, a repeat counts up on the same row. Never the key. */
async function keyAlert(t: ThreadRow, why: string): Promise<void> {
  const { clientId, client } = t.dmAccount;
  const key = `dm_ai_key:${clientId}`;
  await prisma.systemAlert.upsert({
    where: { agencyId_key: { agencyId: client.agencyId, key } },
    create: {
      agencyId: client.agencyId,
      key,
      kind: "dm_ai_key",
      severity: "error",
      clientId,
      message: `The Claude key that writes AI replies for ${client.name} cannot be used, so no reply is written. Check the key in AI Replies.`,
      detail: why.slice(0, 500),
    },
    update: { detail: why.slice(0, 500), lastSeenAt: new Date(), count: { increment: 1 }, dismissedAt: null },
  });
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
  // A no-reply label a person locked (C1): the model is not asked. An opt-out is still read, so a STOP there turns the AI off.
  const noReply = !!t.aiLabel && (DM_AI_NO_REPLY as readonly string[]).includes(t.aiLabel);
  if (noReply && t.aiLabelLocked && !dmAiOptOut(chat.lastIn.text)) return finish({ status: "skipped", reason: "Labeled as a chat the AI does not answer" });

  const brandRow = t.dmAccount.client.dmAiBrand;
  const brand = dmAiBrandOf(brandRow as unknown as Record<string, unknown> | null, decryptSecret);
  // A Claude key that is saved but cannot be read: never the agency's key in its place, or the brand's spend moves there in silence.
  const keyLost = !!brandRow?.anthropicKeyEnc && !brand.anthropicKey;
  const known = (t.aiFacts && typeof t.aiFacts === "object" && !Array.isArray(t.aiFacts) ? t.aiFacts : {}) as Partial<DmAiFacts>;

  // Core dmAiTurn, the same steps as Try a test message: an opt-out stops it
  // before the model. Everything else goes through the model, the code rules,
  // the name guard and the automated-assistant line, and comes back as one decision.
  const turn = await dmAiTurn({
    clientId: t.dmAccount.clientId,
    brandName: t.dmAccount.client.name,
    handle: t.dmAccount.socialAccount.handle,
    channel: dmAiChannelOf(dmPlatformOf(t.dmAccount.platform)),
    settings,
    brand,
    text: chat.lastIn.text,
    name: t.contact.displayName ?? t.contact.handle,
    lines: chat.lines,
    now,
    timeZone: env.BUSINESS_TIMEZONE,
    rules: origin === "auto",
    stage: t.contact.stage as DmStage,
    label: t.aiLabel as DmAiLabel | null,
    labelLocked: t.aiLabelLocked,
    facts: known,
    event: "message",
    write: (prompt, apiKey) => (keyLost ? Promise.reject(new Error("The brand's saved Claude key could not be read. Save it again in AI Replies.")) : writer(prompt, apiKey)),
    needsDisclosure: () => needsDisclosure(t.id),
  }).catch((e: unknown) => {
    const x = e as { status?: unknown; forced?: { code: string; why: string } } | null;
    return { step: "error" as const, reason: msg(e), status: x?.status, forced: x?.forced };
  });
  if (turn.step === "error") {
    // The key cannot be read, or Claude refused it (401, 403) or its billing (402): a person has to fix it.
    if (keyLost || [401, 402, 403].includes(turn.status as number)) await keyAlert(t, turn.reason);
    // The code had already decided that a person takes over (a handoff rule, a photo, a source that is down):
    // the chat still goes to the team, with no line to the customer. Not a chat with a no-reply label, which gets nothing.
    if (turn.forced && origin === "auto" && !noReply) {
      await prisma.dmThread.update({ where: { id: t.id }, data: { aiHandoffAt: now, aiHandoffReason: `${turn.forced.code}: ${turn.forced.why}`.slice(0, 120) } });
      await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "thread" });
      return finish({ status: "handoff", kind: "handoff", reason: turn.forced.why });
    }
    return finish({ status: "failed", reason: turn.reason });
  }
  // They asked not to be messaged: the AI and the DM automations stop in this chat.
  if (turn.step === "optout") {
    await prisma.dmThread.update({ where: { id: t.id }, data: { aiOff: true, pausedAt: now } });
    await prisma.dmAiDraft.updateMany({ where: { threadId: t.id, status: "queued" }, data: { status: "discarded", reason: DM_AI_OPT_OUT_WHY } });
    return finish({ status: "skipped", reason: "Asked not to be messaged: AI and auto replies are off in this chat" });
  }
  const w = turn.written;
  const d = turn.decision;
  const row = {
    model: w.model,
    // Every token the model read, cached or not. The cost counts each kind at its own price.
    inputTokens: w.inputTokens + w.cacheWriteTokens + w.cacheReadTokens,
    outputTokens: w.outputTokens,
    costCents: dmAiCostCents({ input: w.inputTokens, cacheWrite: w.cacheWriteTokens, cacheRead: w.cacheReadTokens, output: w.outputTokens }),
    note: d.note || null,
    stage: d.stage,
  };

  // What the chat is, what it learned, and whether a person takes over. A label a person set stays, a chat
  // the AI could not place gets none (and no handoff: their next message gets a fresh turn), and a fact
  // that is known is never replaced by an empty one.
  const learned = Object.fromEntries(Object.entries(d.facts).filter(([, v]) => v));
  const thread: Prisma.DmThreadUpdateInput = {
    ...(!t.aiLabelLocked && d.label && d.handoff !== "unsure" ? { aiLabel: d.label } : {}),
    ...(Object.keys(learned).length ? { aiFacts: { ...known, ...learned } } : {}),
    // The code first, then why: Needs you shows the line, and the text to the owner needs the code.
    ...(d.action === "handoff" && origin === "auto" ? { aiHandoffAt: now, aiHandoffReason: [d.handoff, d.reason].filter(Boolean).join(": ").slice(0, 120) } : {}),
  };
  if (Object.keys(thread).length) {
    await prisma.dmThread.update({ where: { id: t.id }, data: thread });
    await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "thread" });
  }

  // A thanks line and the holding line of a handoff are for native Instagram chats only. Everywhere else
  // a thanks sends nothing and a handoff stays quiet, as before. At most one thanks per chat in 24 hours.
  // A thanks is the AI's own line or nothing (C21): a person who asked for a draft gets "No reply needed".
  const native = t.source === "native";
  const noThanks =
    d.action !== "thanks"
      ? null
      : !native || origin !== "auto"
        ? "No reply needed"
        : (await prisma.dmAiDraft.findFirst({ where: { threadId: t.id, kind: "thanks", createdAt: { gt: new Date(now.getTime() - DAY) } }, select: { id: true } }))
          ? "Already thanked them in the last 24 hours"
          : null;
  if (d.action === "ignore" || noThanks) {
    return finish({ ...row, status: "skipped", reason: noThanks ?? (d.handoff === "unsure" ? d.reason : d.reason ? `No reply needed: ${d.reason}` : "No reply needed") });
  }
  if (d.action === "handoff" && !(native && d.bubbles.length)) return finish({ ...row, status: "handoff", kind: "handoff", reason: d.reason });
  // A reply, a thanks, or the holding line of a handoff. Autopilot sends it 47.5 s after their message; everything else waits for a person.
  const autopilot = origin === "auto" && settings.mode === "autopilot";
  // On drafts only a thanks is discarded: it is never left as a draft for a person (C21).
  const lost = d.action === "thanks" && !autopilot;
  return finish({
    ...row,
    status: autopilot ? "queued" : lost ? "discarded" : "draft",
    kind: d.action,
    asked: d.asked,
    bubbles: d.bubbles,
    reason: lost ? "Drafts only: a thanks line is sent on autopilot or not at all" : d.reason || null,
    sendAt: autopilot ? new Date(Math.max(chat.lastIn.at.getTime() + dmAiDelayMs(settings), now.getTime())) : null,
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
    // The holding line of a handoff: the chat is already with the team, so no fresh turn would come for a
    // newer message, and "handed to the team" is the one gate that must not stop it. Every other gate holds.
    const holding = d.kind === "handoff";
    const newest = await prisma.dmMessage.findFirst({
      where: { threadId: t.id, direction: "in" },
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      select: { externalId: true, text: true, transcript: true },
    });
    // No fresh turn would read a STOP they wrote after the handoff, so it is read here: the same stop as in draftThread.
    if (holding && dmAiOptOut(newest?.text || newest?.transcript)) {
      await prisma.dmThread.update({ where: { id: t.id }, data: { aiOff: true, pausedAt: now } });
      await prisma.dmAiDraft.updateMany({ where: { threadId: t.id, status: "queued" }, data: { status: "discarded", reason: DM_AI_OPT_OUT_WHY } });
      await finish({ status: "discarded", reason: DM_AI_OPT_OUT_WHY, sendAt: null });
      continue;
    }
    // They wrote again while it waited: this answer is stale; the next tick writes a fresh one.
    if (!holding && newest && newest.externalId !== d.forExternalId) {
      await finish({ status: "discarded", reason: "They wrote again before it went out" });
      continue;
    }
    const ctx = await contextOf(t, settings, now, null);
    const block = dmAiNoSend(holding ? { ...ctx, thread: { ...ctx.thread, aiHandoffAt: null } } : ctx);
    if (block) {
      // A thanks that cannot go out is discarded, never kept as a draft for a person (C21).
      await finish({ status: d.kind === "thanks" ? "discarded" : block.keep === "draft" ? "draft" : "skipped", reason: block.reason, sendAt: null });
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
