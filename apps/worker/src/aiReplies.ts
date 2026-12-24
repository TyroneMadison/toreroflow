import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { decryptSecret, dmAiWriter, getPrisma, Prisma, publishDmEvent, tiktokThreadState, withBackupKey, type DmAccount, type DmAiDraft } from "@toreroflow/db";
import {
  DM_AI_CAP_KINDS,
  DM_AI_ERROR_TEXT,
  DM_AI_HISTORY,
  DM_AI_NO_REPLY,
  DM_AI_QUIET_MS,
  DM_WINDOW_MS,
  dmAiBrandOf,
  dmAiChannelOf,
  dmAiCostCents,
  dmAiDelayMs,
  dmAiErrorKind,
  dmAiErrorStops,
  DM_AI_BOOK_WHY,
  DM_AI_FOLLOW_MS,
  dmAiFollowAt,
  dmAiLeadType,
  dmAiNoDraft,
  dmAiNoFollow,
  dmAiOneMessage,
  dmAiNoSend,
  dmAiOptOutIn,
  dmAiSettingsOf,
  dmAiStoryLike,
  dmAiTurn,
  fetchDmKnowledge,
  dmPlatformOf,
  DM_AI_OPT_OUT_WHY,
  sourceHeaders,
  TIKTOK_DM,
  tiktokSendError,
  tiktokWindow,
  type DmAiContext,
  type DmAiDoc,
  type DmAiEvent,
  type DmAiFacts,
  type DmAiLabel,
  type DmAiLine,
  type DmAiPrompt,
  type DmAiSettings,
  type DmAiTurnInput,
  type DmAiWritten,
  type DmStage,
} from "@toreroflow/core";
import { igLastMessage, igMessage, igProfile, igReact, igSend, igStories, igTyping, InstagramError, partsFromApi, previewOf, pullMedia, ZernioError, ZernioProvider } from "@toreroflow/publishers";
import { ingest, markRevoked, otherBot, sentByAi, WROTE_AGAIN } from "./dm";
import { env } from "./env";
import { assertPublicUrl } from "./publicHost";
import { knownStories, lookAhead, lookAtStories, storyReplyOf } from "./storyLook";
import { transcribe } from "./transcribe";

/**
 * AI replies, the worker half (F5): when a native Instagram chat goes quiet,
 * write a reply with Claude from the chat and the account's notes; leave it as
 * a draft for the Inbox composer, or, on an account a person switched to
 * autopilot, send it seconds after their message (DM_AI_REPLY_WAIT_MS) with the typing dots.
 *
 * OFF until a person turns it on (dmAiSettingsOf of no row is off). Every
 * send re-checks the gates at send time (core dmAiNoSend): the agency kill
 * switch, the 24h window, a paused or handed-off chat, a reply by the team in
 * the meantime, quiet hours and the daily cap. Core dmAiTurn gives back one
 * decision: reply, thanks, handoff (a person takes over; on native Instagram
 * the chat first gets one holding line) or ignore (nothing is sent). A chat it
 * cannot place is skipped, never handed off. A Claude call that fails is read
 * by its kind (core dmAiError): a key that is refused, out of budget or
 * unpaid hands the call to the brand's backup key, and with no backup that
 * works it stops the AI and the chat goes to Needs you, a busy Claude is tried
 * again (3 tries, 10 minutes at most), anything else goes to a person at
 * once. Messenger and Instagram read
 * through Zernio are never written for unprompted and never sent by the AI: a person asks for a
 * draft there, and sends it. One draft per inbound message (unique), so a
 * retry or a second tick never writes or sends twice.
 *
 * AI Responder, native Instagram only. A handoff texts the owner through the
 * brand's alert link the moment it is stored (alertOwner: the account, the
 * lead type, the code, who asked and what they asked). A reply that asked a
 * question arms the follow-ups of core DM_AI_FOLLOW_MS, each written when it
 * is due and sent only if nobody wrote in between; after the last one the chat
 * is labeled "quiet". There are none now: the AI never texts twice in a row,
 * it sends one reply and waits for them. A voice note is
 * heard before the turn (30 seconds at most), one that cannot be heard goes
 * to a person. What the story they replied to shows is looked up once per
 * story (storyLook.ts, 40 seconds at most), and a story that cannot be looked
 * at costs the turn nothing else. Before every send the chat is read from Instagram once more,
 * so a reply the owner typed on his phone is seen and nothing is sent over it.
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
export type AiWriter = (prompt: DmAiPrompt, apiKey?: string, warm?: boolean) => Promise<DmAiWritten>;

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

/** A voice note's words from the captions service, or null when it could not be heard. */
export type AiHear = (file: string) => Promise<string | null>;
let hear: AiHear = async (file) => (await transcribe(file))?.segments.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim() || null;
/** How long the voice notes of one turn may take together (C16): the captions service can wait 45 minutes behind a video. */
let hearMs = 30_000;
/** The check swaps the captions service for a script, and the wait for a short one. */
export const setAiHear = (h: AiHear, ms = 30_000): void => {
  hear = h;
  hearMs = ms;
};

/**
 * The brand's stored knowledge for a turn: website pages, files, corrections
 * (core DmAiDoc rows, corrections newest first). This is the seam for the
 * knowledge base (apps/worker/src/knowledge.ts): until a loader is set a turn
 * reads the live sources only. A loader that fails costs the turn its stored
 * knowledge, never the reply.
 */
export type AiKnowledge = (clientId: string) => Promise<DmAiDoc[]>;
let knowledgeOf: AiKnowledge = async () => [];
export const setAiKnowledge = (load: AiKnowledge): void => {
  knowledgeOf = load;
};
const knowledgeFor = (clientId: string): Promise<DmAiDoc[]> =>
  knowledgeOf(clientId).catch((e: unknown) => {
    console.error("[ai] knowledge", clientId, msg(e));
    return [];
  });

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

const loadThread = (id: string) => prisma.dmThread.findUnique({ where: { id }, include: threadInclude });

const isFriend = (t: ThreadRow) => t.contact.tags.some((x) => x.tag.name.trim().toLowerCase() === "friend");
/** What counts toward the daily cap: replies, thanks lines and holding lines. Follow-ups do not (A6). */
const CAPPED_KINDS = [...DM_AI_CAP_KINDS];
const sentToday = (dmAccountId: string, now: Date) =>
  prisma.dmAiDraft.count({ where: { dmAccountId, status: "sent", sentHow: "auto", kind: { in: CAPPED_KINDS }, sentAt: { gt: new Date(now.getTime() - DAY) } } });

const handleKey = (h: string | null | undefined) => (h ?? "").trim().replace(/^@/, "").toLowerCase();
/**
 * R11: the person on the other side is one of the brand's own accounts (their
 * handle is another DM account of the same client). The two never answer each
 * other. A contact whose handle could not be read is not caught here: the
 * limit of written replies per chat (C27) stops that loop.
 */
async function isOwnAccount(t: ThreadRow): Promise<boolean> {
  const handle = handleKey(t.contact.handle);
  if (!handle) return false;
  const others = await prisma.dmAccount.findMany({ where: { clientId: t.dmAccount.clientId, platform: t.dmAccount.platform, id: { not: t.dmAccountId } }, select: { username: true } });
  return others.some((a) => handleKey(a.username) === handle);
}

/**
 * True the first time in 24 hours for this key: an AppSetting row holds when, as the kill switch does.
 * first: done before that row is written, so one that fails is done again the next time.
 */
async function firstToday(agencyId: string, key: string, now: Date, first?: () => Promise<void>): Promise<boolean> {
  const row = await prisma.appSetting.findUnique({ where: { agencyId_key: { agencyId, key } } });
  const at = (row?.value as { at?: string } | null)?.at;
  if (at && now.getTime() - Date.parse(at) < DAY) return false;
  await first?.();
  const value = { at: now.toISOString() };
  await prisma.appSetting.upsert({ where: { agencyId_key: { agencyId, key } }, create: { agencyId, key, value }, update: { value } });
  return true;
}

/** TikTok live state for the gates: the window from Zernio's newest messages, not the stored row. */
type TikTokLive = { lastInboundAt: Date | null; lastDirection: "in" | "out" | null; repliesLeft: number };

/** An automation that is sending right now may still fail. This long after its claim, a run that waits counts as the answer. */
const AUTOMATION_SENDS_MS = 30_000;

async function contextOf(t: ThreadRow, settings: DmAiSettings, now: Date, forExternalId: string | null, live?: TikTokLive): Promise<DmAiContext & { automationSending: boolean }> {
  const a = t.dmAccount;
  const platform = dmPlatformOf(a.platform);
  const lastInboundAt = live ? (live.lastInboundAt ?? t.lastInboundAt) : t.lastInboundAt;
  const answered = forExternalId
    ? await prisma.dmAutomationRun.findFirst({
        where: { dmAccountId: a.id, eventKey: `message:${forExternalId}`, status: { in: ["sent", "queued", "gated", "dry_run"] } },
        select: { status: true, updatedAt: true },
      })
    : null;
  return {
    automationSending: answered?.status === "queued" && !!answered.updatedAt && now.getTime() - answered.updatedAt.getTime() < AUTOMATION_SENDS_MS,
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
  const last = await prisma.dmAiDraft.findFirst({ where: { threadId, status: "sent", kind: { not: "like" }, sentAt: { not: null } }, orderBy: { sentAt: "desc" }, select: { sentAt: true, bubbles: true } });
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

/** Their newest message that is still there: one they took back is not read (chatOf), so it is not the newest here either. */
const newestIn = (threadId: string) =>
  prisma.dmMessage.findFirst({ where: { threadId, direction: "in", unsentAt: null }, orderBy: [{ sentAt: "desc" }, { id: "desc" }], select: { externalId: true } });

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
  // ponytail: told apart by the words, because a draft row holds only the id of its first message. A line the owner
  // typed in the very words of an AI reply reads as the AI's here (the pause and the send gates go by the message
  // id, dm.ts isOwnSend, so they are not fooled). Keep every sent id on the row if the model must know that too.
  const aiSent = await prisma.dmAiDraft.findMany({ where: { threadId: t.id, status: "sent", sentHow: "auto", kind: { not: "like" } }, orderBy: { sentAt: "desc" }, take: DM_AI_HISTORY, select: { bubbles: true, forExternalId: true, messageExternalId: true } });
  const ours = new Set(aiSent.flatMap((d) => d.bubbles));
  if (t.source === "native") {
    const stored = await prisma.dmMessage.findMany({
      where: { threadId: t.id, unsentAt: null, status: "sent" },
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      take: DM_AI_HISTORY,
    });
    stored.reverse();
    // An old keyword bot's lines are nobody's answer: what it said right after their newest message is left out, so that message still gets one.
    const flags = otherBot(stored, (m) => ours.has(m.text ?? ""));
    const bot = new Set(stored.filter((_, n) => flags[n]));
    while (bot.has(stored.at(-1)!)) stored.pop();
    // What they wrote while a reply of ours was on its way stands after it: that reply never saw it.
    const rows: typeof stored = [];
    for (const m of stored) {
      const text = m.text ?? "";
      const reply = m.direction === "out" && !bot.has(m) ? (aiSent.find((d) => d.messageExternalId === m.externalId) ?? aiSent.find((d) => d.bubbles.includes(text))) : undefined;
      const base = reply?.forExternalId.split("#")[0];
      const unseen: typeof stored = [];
      if (rows.some((x) => x.externalId === base))
        for (let n = rows.length - 1; rows[n]!.externalId !== base && (rows[n]!.direction === "in" || bot.has(rows[n]!)); n--) if (rows[n]!.direction === "in") unseen.unshift(...rows.splice(n, 1));
      rows.push(m, ...unseen);
    }
    const last = [...rows].reverse().find((m) => m.direction === "in");
    const stories = rows.some((m) => storyReplyOf(m.attachments)) ? await knownStories(t.dmAccount.client.agencyId, t.dmAccountId) : null;
    return {
      // A voice note is read as its words, once they are stored, and a story reply with what the story shows.
      lines: rows.map((m) => ({
        direction: m.direction === "out" ? "out" : "in",
        text: m.text || m.transcript,
        kinds: kindsOf(m.attachments),
        owner: m.direction === "out" && !ours.has(m.text ?? "") && !bot.has(m),
        voice: !m.text && !!m.transcript,
        story: m.direction === "in" ? stories?.get(storyReplyOf(m.attachments)?.id ?? "") : undefined,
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

/**
 * The Claude key that writes for this brand cannot be used: said once where the operator looks, a repeat counts up on
 * the same row. backup: the first key only, and the backup key writes. Never the key.
 */
async function keyAlert(t: ThreadRow, why: string, backup = false): Promise<void> {
  const { clientId, client } = t.dmAccount;
  const key = `${backup ? "dm_ai_backup" : "dm_ai_key"}:${clientId}`;
  await prisma.systemAlert.upsert({
    where: { agencyId_key: { agencyId: client.agencyId, key } },
    create: {
      agencyId: client.agencyId,
      key,
      kind: "dm_ai_key",
      severity: backup ? "warning" : "error",
      clientId,
      message: backup
        ? `The first Claude key for the AI replies of ${client.name} stopped working. Replies run on the backup key until it works again.`
        : `The Claude key that writes AI replies for ${client.name} cannot be used, so no reply is written. Check the key in AI Replies.`,
      detail: why.slice(0, 500),
    },
    update: { detail: why.slice(0, 500), lastSeenAt: new Date(), count: { increment: 1 }, dismissedAt: null },
  });
}

/** Who asked, for the text to the owner: the Instagram username, asked from Instagram and kept when the chat has none yet, else the name. */
async function customerOf(t: ThreadRow): Promise<string | null> {
  let handle = handleKey(t.contact.handle);
  const token = tokenOf(t.dmAccount);
  if (!handle && token && t.source === "native") {
    const { username } = await igProfile(token, t.contact.externalId);
    handle = handleKey(username);
    if (handle) await prisma.dmContact.update({ where: { id: t.contact.id }, data: { handle } });
  }
  return handle ? `@${handle}` : (t.contact.displayName?.trim() || null);
}

/** What they asked: every line they wrote since our side's last one, a voice note as its words. Null for a photo with no words. */
async function questionOf(t: ThreadRow, now: Date): Promise<string | null> {
  if (t.source !== "native") return null;
  const chat = await chatOf(t, now);
  if ("error" in chat) return null;
  const since = chat.lines.slice(chat.lines.map((l) => l.direction).lastIndexOf("out") + 1);
  return since.flatMap((l) => l.text?.trim() || []).join(" / ") || chat.lastIn?.text?.trim() || null;
}

/**
 * Texts the owner that a chat needs him (DESIGN 8.2), through the brand's own
 * alert link with the brand's bot key. The text holds the account, the kind
 * of lead, the reason code, and who asked and what they asked (since 21 Dec
 * 2026), so the owner can answer from his own DMs. The website cleans
 * and cuts both. A chat the AI could not place ("unsure")
 * is a skipped turn in core, not a handoff, so it never gets here (C1). One
 * try, 12 seconds (the link itself waits up to 10 for the texting provider),
 * no redirect followed. Only 201 with accepted true is a text that went out
 * (a 200 is the link's dry run): it is stored on the chat (aiAlertAt) when
 * the text is for its handoff. Anything else is said once where the operator
 * looks, and the chat still shows in Needs you. It never throws, so a text
 * that fails never fails, delays or undoes a draft. The key and what the link
 * answers are never logged or stored.
 *
 * "wants_person" tells the owner the customer got the business number (Q19),
 * so it goes out only with gotNumber: a line that leaves in this turn holds a
 * phone number. Without it the code sent is "other".
 */
async function alertOwner(t: ThreadRow, code: string, label: string | null, now: Date, forHandoff = true, gotNumber = false): Promise<void> {
  const { clientId, client } = t.dmAccount;
  try {
    const brand = dmAiBrandOf(client.dmAiBrand as unknown as Record<string, unknown> | null, decryptSecret);
    // One alert link per brand: the first one saved is the one.
    const { url, to } = brand.sources.find((s) => s.kind === "alert") ?? {};
    let failed = url ? null : "No owner text alert link is saved for this brand";
    if (url && !(await assertPublicUrl(url).then(() => true, () => false))) failed = "The owner text alert link is not a public web address";
    if (url && !failed) {
      // Neither may hold up the text: without them it still says which account and why.
      const [customer, question] = await Promise.all([customerOf(t).catch(() => null), questionOf(t, now).catch(() => null)]);
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...sourceHeaders(brand) },
        body: JSON.stringify({
          account: handleKey(t.dmAccount.username ?? t.dmAccount.socialAccount.handle),
          leadType: dmAiLeadType(label),
          reason: code === "wants_person" && !gotNumber ? "other" : code,
          ...(customer ? { customer: customer.slice(0, 200) } : {}),
          ...(question ? { question: question.slice(0, 1000) } : {}),
          // The number typed in the app. Without one the website texts the number it holds.
          ...(to ? { to } : {}),
        }),
        redirect: "manual",
        signal: AbortSignal.timeout(12_000),
      }).catch(() => null);
      const accepted = res?.status === 201 && (await acceptedBy(res));
      await res?.body?.cancel().catch(() => undefined);
      if (!res) failed = "The owner text alert link did not answer in 12 seconds";
      else if (!accepted) failed = res.status === 200 || res.status === 201 ? `The owner text alert link answered ${res.status} and sent no text` : `The owner text alert link answered ${res.status}`;
    }
    if (!failed) {
      if (!forHandoff) return;
      await prisma.dmThread.update({ where: { id: t.id }, data: { aiAlertAt: now } });
      await publishDmEvent({ clientId, threadId: t.id, kind: "thread" });
      return;
    }
    const key = `dm_ai_alert:${clientId}`;
    await prisma.systemAlert.upsert({
      where: { agencyId_key: { agencyId: client.agencyId, key } },
      create: {
        agencyId: client.agencyId,
        key,
        kind: "dm_ai_alert",
        severity: "error",
        clientId,
        message: `The text that tells the owner of ${client.name} a chat needs him did not go out. The chat is still in Needs you. Check the owner text alert link in AI Replies.`,
        detail: failed,
      },
      update: { detail: failed, lastSeenAt: new Date(), count: { increment: 1 }, dismissedAt: null },
    });
  } catch (e) {
    console.error("[ai] owner alert", t.id, msg(e));
  }
}

/** Whether the alert link's answer says the text was taken: accepted true in its first 4 KB of JSON. Read for that one word, never kept. */
async function acceptedBy(res: Response): Promise<boolean> {
  const reader = res.body?.getReader();
  if (!reader) return false;
  const chunks: Uint8Array[] = [];
  try {
    for (let size = 0; size < 4096; ) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
    return (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { accepted?: unknown } | null)?.accepted === true;
  } catch {
    return false;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** A phone number in a line, in the shapes core's number guard reads: "(561) 555-0100", "561-555-0100", "561 555 0100". */
// ponytail: any phone number counts as the business number. Core (dmAiTurn) already puts the brand's number into a
// "wants_person" handoff, calls the handoff "other" when it has none to give, and lets no number through that is not
// in the brand's own knowledge: this only asks whether such a line really leaves in this turn. Compare with the
// number itself if core ever hands it over.
const PHONE_RE = /\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;

/** The handoffs where the AI only had no answer: each is a text to the owner that can wait, so he gets a few a day. */
const SOFT_CODES = ["no_answer", "not_on_site", "other", "photo", "voice_unreadable", "site_down"];
const SOFT_TEXTS_A_DAY = 3;
/**
 * Whether this handoff is worth a text. A deal, an investor, a complaint and
 * someone asking for a person always are (core says so as "urgent", also when
 * the code is a photo or a source that is down). For the rest the owner gets
 * three in 24 hours for the whole brand, and every chat still shows in Needs you.
 */
// ponytail: counted by the chats whose text went out (aiAlertAt), so one the team let the AI back into drops out of the count.
async function textsOwner(t: ThreadRow, code: string, now: Date, urgent = false): Promise<boolean> {
  if (urgent || !SOFT_CODES.includes(code)) return true;
  const sent = await prisma.dmThread.count({
    where: { dmAccount: { clientId: t.dmAccount.clientId }, aiAlertAt: { gt: new Date(now.getTime() - DAY) }, OR: SOFT_CODES.map((c) => ({ aiHandoffReason: { startsWith: c } })) },
  });
  return sent < SOFT_TEXTS_A_DAY;
}

/** One text decision at a time: chats are handled side by side, and two that count at the same moment would both read "one left today". */
// ponytail: the daily cap is not decided this way, so a rush can pass it by the few replies that go out at the same moment.
const turns = new Map<string, Promise<unknown>>();
const inTurn = <T>(line: string, run: () => Promise<T>): Promise<T> => {
  const mine = (turns.get(line) ?? Promise.resolve()).then(run);
  turns.set(line, mine.catch(() => undefined));
  return mine;
};

/** A person takes over with nothing sent to the customer (so never "they got the number"): on the chat first, then the text to the owner. */
async function handOff(t: ThreadRow, code: string, why: string, now: Date, urgent = false): Promise<void> {
  await prisma.dmThread.update({ where: { id: t.id }, data: { aiHandoffAt: now, aiHandoffReason: `${code}: ${why}`.slice(0, 120), aiAlertAt: null } });
  await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "thread" });
  // Someone who may put money in is never one of the few a day, also when no answer could be written.
  await inTurn(t.dmAccount.clientId, async () => {
    if (await textsOwner(t, code, now, urgent || t.aiLabel === "investor")) await alertOwner(t, code, t.aiLabel, now);
  });
}

/**
 * What Instagram holds for this chat right now, into the stored rows, through
 * the same ingest as the webhook: a reply the owner typed on his phone that
 * no echo brought is stored (dm.ts then pauses the AI), and so is a message
 * of theirs the webhook has not delivered yet. False when Instagram could not
 * be read. With no usable token there is nothing to read, and the gates say so.
 */
async function pullChat(t: ThreadRow, newest?: number): Promise<boolean> {
  const token = tokenOf(t.dmAccount);
  if (!token || !t.dmAccount.externalId) return true;
  try {
    const { conversationId, events } = await igLastMessage(token, t.dmAccount.externalId, t.contact.externalId, newest);
    // Oldest first, as they were written.
    await ingest([...events].reverse(), conversationId ? { conversationId } : {});
    return true;
  } catch (e) {
    if (e instanceof InstagramError && e.tokenInvalid) await markRevoked(t.dmAccount, e.message);
    console.error("[ai] read chat", t.id, msg(e));
    return false;
  }
}

const VOICE_MAX_BYTES = 10 * 1024 * 1024;
/** One voice note into a temp file and through the captions service. Null when it cannot be heard. */
async function hearOne(token: string, mid: string, file: string): Promise<string | null> {
  // The link stored with the message expires: Instagram is asked for a fresh one.
  const res = await pullMedia(partsFromApi(await igMessage(token, mid)).find((p) => p.type === "audio")?.url);
  if (!res?.body) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    // More than 10 MB is not a voice note: the rest is not read.
    if (size > VOICE_MAX_BYTES) return null;
    chunks.push(chunk);
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.concat(chunks));
  return hear(file);
}

/**
 * Their voice notes since our last message, as words (DESIGN 4.1): at most 3,
 * and 30 seconds for all of them (C16), because the captions service can be
 * busy with a video for much longer. The words go on the message row, where
 * the turn and the Inbox read them. One that cannot be heard keeps none, and
 * core dmAiTurn then hands the chat to a person (voice_unreadable). The temp
 * file is deleted whatever happens. True when any words were stored.
 *
 * ponytail: a note that ran out of time is dropped here, but its request to
 * the captions service is not cancelled. Pass an AbortSignal through
 * transcribe.ts if those ever pile up.
 */
async function hearVoiceNotes(t: ThreadRow): Promise<boolean> {
  const token = tokenOf(t.dmAccount);
  if (t.source !== "native" || !token) return false;
  const rows = await prisma.dmMessage.findMany({ where: { threadId: t.id, unsentAt: null, status: "sent" }, orderBy: [{ sentAt: "desc" }, { id: "desc" }], take: DM_AI_HISTORY });
  const ours = rows.findIndex((m) => m.direction === "out");
  const notes = (ours < 0 ? rows : rows.slice(0, ours)).filter((m) => m.direction === "in" && !m.text && !m.transcript && kindsOf(m.attachments).includes("audio")).slice(0, 3);
  const until = Date.now() + hearMs;
  let heard = false;
  for (const m of notes.reverse()) {
    const left = until - Date.now();
    if (left <= 0) break;
    // A random name: nothing of the person is in a file name.
    const file = path.join(env.STORAGE_DIR, t.dmAccount.clientId, "dm-voice", `${randomUUID()}.m4a`);
    let timer: NodeJS.Timeout | undefined;
    // The file goes when its own work is over, not only when the wait is: a note that reaches the disk after
    // the time ran out would otherwise stay there for good.
    const job = hearOne(token, m.externalId, file);
    void job.catch(() => null).finally(() => fs.rm(file, { force: true }).catch(() => undefined));
    try {
      const words = await Promise.race([
        job,
        new Promise<null>((done) => {
          timer = setTimeout(() => done(null), left);
        }),
      ]);
      if (words?.trim()) {
        await prisma.dmMessage.update({ where: { id: m.id }, data: { transcript: words.trim().slice(0, 4000) } });
        heard = true;
      }
    } catch (e) {
      console.error("[ai] voice note", t.id, msg(e));
    } finally {
      clearTimeout(timer);
      await fs.rm(file, { force: true }).catch(() => undefined);
    }
  }
  return heard;
}

/** What a model call cost, as the columns of its draft row. Every token it read counts, cached or not, each kind at its own price. */
const usageOf = (w: DmAiWritten) => ({
  model: w.model,
  inputTokens: w.inputTokens + w.cacheWriteTokens + w.cacheReadTokens,
  outputTokens: w.outputTokens,
  costCents: dmAiCostCents({ input: w.inputTokens, cacheWrite: w.cacheWriteTokens, cacheRead: w.cacheReadTokens, output: w.outputTokens }),
});

const secs = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** What Claude keeps ready: the cached part of a prompt, for the key it was read with (another Claude account does not have it). A hash, so no key stays in here. */
const cachedPart = (p: DmAiPrompt, apiKey = ""): string => createHash("sha256").update(`${apiKey}\n${p.stable}\n${p.live}`).digest("hex");
/** Each brand's last one, and when Claude read it. */
const warmed = new Map<string, { part: string; at: number }>();
/** Claude keeps it for an hour after its last use, and keepWarm looks every 10 minutes. */
const WARM_MS = 45 * 60_000;
const NOTHING: DmAiWritten = { text: "", model: "", inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, refused: true };

const KEY_LOST = "The brand's saved Claude key could not be read. Save it again in AI Replies.";

const sourceFetch: typeof fetch = async (url, init) => (await assertPublicUrl(String(url)), fetch(url, init));

/** What a reply and a follow-up give core dmAiTurn alike: the brand, the chat, what is known, the stored knowledge and the writer. */
async function turnOf(t: ThreadRow, settings: DmAiSettings, lines: DmAiLine[], now: Date) {
  const { clientId, client } = t.dmAccount;
  const brandRow = await withBackupKey(prisma, client.agencyId, clientId, client.dmAiBrand);
  const brand = dmAiBrandOf(brandRow, decryptSecret);
  // A Claude key that is saved but cannot be read: never the agency's key in its place, or the brand's spend moves there in silence.
  const keyLost = !!brandRow.anthropicKeyEnc && !brand.anthropicKey;
  const known = (t.aiFacts && typeof t.aiFacts === "object" && !Array.isArray(t.aiFacts) ? t.aiFacts : {}) as Partial<DmAiFacts>;
  const input: Omit<DmAiTurnInput<DmAiWritten>, "text" | "rules" | "event" | "needsDisclosure"> = {
    clientId: t.dmAccount.clientId,
    brandName: t.dmAccount.client.name,
    handle: t.dmAccount.socialAccount.handle,
    channel: dmAiChannelOf(dmPlatformOf(t.dmAccount.platform)),
    settings,
    brand,
    name: t.contact.displayName ?? t.contact.handle,
    lines,
    now,
    timeZone: env.BUSINESS_TIMEZONE,
    stage: t.contact.stage as DmStage,
    label: t.aiLabel as DmAiLabel | null,
    labelLocked: t.aiLabelLocked,
    // C9: a no-reply label silences native Instagram chats only.
    native: t.source === "native",
    facts: known,
    // The replies that went out of the ebook, by the reason their row keeps.
    bookAnswers: await prisma.dmAiDraft.count({ where: { threadId: t.id, status: "sent", reason: { startsWith: DM_AI_BOOK_WHY } } }),
    // The knowledge base comes in here (setAiKnowledge): website pages, files and corrections of this brand.
    knowledge: await knowledgeFor(t.dmAccount.clientId),
    write: async (prompt, apiKey) => {
      if (keyLost) throw new Error(KEY_LOST);
      const from = Date.now();
      const w = await writer(prompt, apiKey);
      warmed.set(clientId, { part: cachedPart(prompt, apiKey), at: Date.now() });
      console.log(`[ai] written in ${secs(Date.now() - from)}: ${w.outputTokens} tokens, ${w.cacheWriteTokens} new to the cache`);
      return w;
    },
    // Once a day for the brand and the reason: every reply tries the first key again, and an alert a person read must
    // not come back with each of them. The reply is written by now, so an alert that cannot be saved never loses it.
    onBackup: async (kind) => {
      try {
        await inTurn(`${clientId}:key`, () => firstToday(client.agencyId, `dm_ai_backup_told:${clientId}:${kind}`, now, () => keyAlert(t, DM_AI_ERROR_TEXT[kind], true)));
      } catch (e) {
        console.error("[ai] backup key alert", t.id, msg(e));
      }
    },
    // A saved live source is a link a person typed: it is called only at a public address, looked up again
    // before every call, because a name can move. One that fails reads as a source that could not be reached.
    fetchImpl: sourceFetch,
  };
  return { keyLost, known, input };
}

/** So many replies written in one chat in 24 hours is a loop (two bots, a prank): a person takes over, and no more is spent (C27). An investor is asked seven questions, so that chat gets more. */
const turnsADay = (t: ThreadRow): number => (t.aiLabel === "investor" ? 30 : 20);

/**
 * A turn Claude was too busy for, or that a restart cut off, does not burn
 * their message: it is tried again on a later tick, 3 tries in all, a minute
 * apart, and none later than 10 minutes after their message. Then a person
 * takes over (no_answer). A try that failed gives up its row's name
 * ("<mid>#try:<when>"), so the raw query in draftQuietThreads picks the chat
 * again and every gate is checked again before the next try.
 *
 * ponytail: a chat that waits for its next try is picked on every tick (two
 * small reads, then nothing) and holds one of the 25 places of the pick for
 * the 2 minutes its tries take. Give the query the time of the last try if
 * an outage with more than 25 chats waiting must not hold newer chats back.
 */
const TRIES = 3;
const RETRY_MS = 60_000;
const RETRY_UNTIL_MS = 10 * 60_000;
const STOPPED = "Stopped halfway and was not picked up again";
const tryName = (mid: string, at: Date) => `${mid}#try:${at.getTime()}`;
/** The tries their message already had: how many, and when the last one ended. */
async function triesOf(threadId: string, mid: string): Promise<{ n: number; last: number }> {
  const rows = await prisma.dmAiDraft.findMany({ where: { threadId, forExternalId: { startsWith: `${mid}#try:` } }, select: { forExternalId: true } });
  return { n: rows.length, last: Math.max(0, ...rows.map((r) => Number(r.forExternalId.split("#try:")[1]) || 0)) };
}

/** A like leaves this long before the reply to the same message. */
const LIKE_AHEAD_MS = 8_000;
/**
 * A reaction on their message: a row of its own beside the one of the turn,
 * with the emoji as its only bubble, so it is never counted, listed or
 * followed up as a message. Only where the AI sends on its own.
 */
async function queueLike(t: ThreadRow, to: { id: string; at: Date }, emoji: string, settings: DmAiSettings): Promise<void> {
  if (t.source !== "native" || settings.mode !== "autopilot") return;
  await prisma.dmAiDraft
    .create({ data: { dmAccountId: t.dmAccountId, threadId: t.id, forExternalId: `${to.id}#react`, status: "queued", origin: "auto", kind: "like", bubbles: [emoji], sendAt: new Date(to.at.getTime() + dmAiDelayMs(settings) - LIKE_AHEAD_MS) } })
    .catch((e: unknown) => {
      if (!isUniqueViolation(e)) throw e;
    });
}
/** The likes the model picks are for now and then: one in a chat in 24 hours, the ones on their stories included. */
const likedToday = async (threadId: string, now: Date): Promise<boolean> =>
  !!(await prisma.dmAiDraft.findFirst({ where: { threadId, kind: "like", status: { in: ["queued", "sending", "sent"] }, createdAt: { gt: new Date(now.getTime() - DAY) } }, select: { id: true } }));

/**
 * Writes one reply for a chat. auto: the worker's own, only where
 * dmAiNoDraft allows. request: a person pressed "Draft with AI" in the Inbox
 * (any account, also one the AI is off for or that is not connected through
 * Instagram yet, DESIGN 4.6: the draft waits for a person and is never sent
 * on its own; the window open). Returns the draft, or null when nothing was
 * written.
 */
export async function draftThread(threadId: string, origin: "auto" | "request", now = new Date(), by: string | null = null): Promise<DmAiDraft | null> {
  // A reply that is on its way is not stored yet, and a turn that cannot see it would say the same again: the next tick looks again.
  if (origin === "auto" && (await prisma.dmAiDraft.findFirst({ where: { threadId, status: "sending", kind: { not: "like" } }, select: { id: true } }))) return null;
  let t = await loadThread(threadId);
  if (!t) return null;
  const settings = dmAiSettingsOf(t.dmAccount.aiSettings as unknown as Record<string, unknown> | null);
  if (!settings.enabled && origin === "auto") return null;
  // A message Claude was too busy for waits a minute for its next try: nothing is read from Instagram before then.
  const waits = (x: { n: number; last: number }) => x.n > 0 && x.n < TRIES && now.getTime() < x.last + RETRY_MS;
  const stored = origin === "auto" ? ((await newestIn(threadId))?.externalId ?? null) : null;
  let tries = stored ? await triesOf(threadId, stored) : { n: 0, last: 0 };
  if (waits(tries)) return null;
  // C22: a chat the webhook brought only a message or two of is read from Instagram first, so the turn sees
  // what was said before, a reply the owner already typed there included.
  if (t.source === "native" && (await prisma.dmMessage.count({ where: { threadId: t.id } })) < 3) {
    // The website is read in that time too, so a new lead does not wait for one after the other.
    void fetchDmKnowledge(t.dmAccount.clientId, dmAiBrandOf(t.dmAccount.client.dmAiBrand, decryptSecret), { now, fetchImpl: sourceFetch }).catch(() => undefined);
    if (await pullChat(t)) t = (await loadThread(threadId)) ?? t;
  }

  const read = async (): Promise<Awaited<ReturnType<typeof chatOf>>> => {
    try {
      return await chatOf(t!, now);
    } catch (e) {
      return { error: `Could not read the chat: ${msg(e)}` };
    }
  };
  let chat = await read();
  const lastId = "error" in chat ? null : (chat.lastIn?.id ?? null);
  let skip: string | null = null;
  if (origin === "auto") {
    if (!lastId) return null;
    // A chat that is read live (TikTok), or a newer message the look at Instagram just brought: its own tries.
    if (lastId !== stored && waits((tries = await triesOf(t.id, lastId)))) return null;
    // A person wrote the last line, whatever the chat's row says (a chat mirrored through Zernio starts with a
    // guess): nobody waits for an answer. The row is put right, unless they wrote in this moment.
    if (t.source === "native" && !("error" in chat) && chat.lines.at(-1)?.owner) {
      await prisma.dmThread.updateMany({ where: { id: t.id, lastInboundAt: t.lastInboundAt }, data: { lastDirection: "out" } });
      return null;
    }
    const ctx = await contextOf(t, settings, now, lastId, "error" in chat ? undefined : chat.live);
    if (dmAiNoDraft({ ...ctx, friend: false, automationAnswered: false })) return null;
    // Whether the automation answers is known in a moment: the next tick looks again, and writes if it failed.
    if (ctx.automationSending) return null;
    // A friend, an automation's answer and the brand's own other account will not change for this message
    // (C25): each gets a row, so the chat is not picked again on every tick.
    skip = dmAiNoDraft(ctx) ?? ((await isOwnAccount(t)) ? "One of the brand's own accounts: the two never answer each other" : null);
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

  if (skip) return finish({ status: "skipped", reason: skip });
  // A voice note is heard first, by the one turn that claimed its message, and the chat is read again with its words.
  if (!("error" in chat) && (await hearVoiceNotes(t))) chat = await read();
  if ("error" in chat) return finish({ status: "failed", reason: chat.error });
  if (!chat.lastIn) return finish({ status: "failed", reason: "They have not written yet, so there is nothing to answer" });
  if (origin === "request" && t.source === "native" && (!t.windowEndsAt || t.windowEndsAt <= now)) {
    return finish({ status: "failed", reason: "The 24 hour reply window closed" });
  }
  // A STOP anywhere in what they wrote since our last message, not only in their newest one: a turn waits for
  // some quiet seconds, so "STOP" and one more message after it are one turn (core reads it the same way).
  // ponytail: the STOP counts until someone on our side writes in the chat. A chat the team switched back on
  // after a STOP, without a reply, is switched off again by their next message. Count from the switch if that gets in the way.
  const optOut = dmAiOptOutIn(chat.lines);
  // A no-reply label a person locked (C1): the model is not asked. An opt-out is still read, so a STOP there turns the AI off.
  const noReply = !!t.aiLabel && (DM_AI_NO_REPLY as readonly string[]).includes(t.aiLabel);
  if (noReply && t.aiLabelLocked && !optOut) return finish({ status: "skipped", reason: "Labeled as a chat the AI does not answer" });
  // An emoji on a story: a like, no words, and no call to pay for.
  const storyLike = origin === "auto" && !optOut ? dmAiStoryLike(chat.lines) : null;
  if (storyLike) {
    if (!noReply) await queueLike(t, chat.lastIn, storyLike, settings);
    return finish({ status: "skipped", reason: chat.lastIn.text ? "No reply needed: an emoji on a story" : "A story reply with no words" });
  }
  // C27: a chat that had that many replies written in a day is not written for again. An opt-out is still read: it costs no call.
  if (origin === "auto" && !optOut) {
    const written = await prisma.dmAiDraft.count({ where: { threadId: t.id, model: { not: null }, createdAt: { gt: new Date(now.getTime() - DAY) } } });
    if (written >= turnsADay(t)) {
      const why = `${turnsADay(t)} replies were written in this chat in 24 hours`;
      await handOff(t, "other", why, now);
      return finish({ status: "handoff", kind: "handoff", reason: why });
    }
  }

  // The tries are used up, or the next one would come more than 10 minutes after their message: a person takes over.
  const lastAt = chat.lastIn.at.getTime();
  const tooLate = (at: number) => at > lastAt + RETRY_UNTIL_MS;
  if (tries.n && !optOut && (tries.n >= TRIES || tooLate(now.getTime()))) {
    await handOff(t, "no_answer", DM_AI_ERROR_TEXT.busy, now);
    return finish({ status: "handoff", kind: "handoff", reason: DM_AI_ERROR_TEXT.busy });
  }

  // The model is asked from here on, so this is where a story they replied to is worth a look.
  let { lines } = chat;
  if (!optOut && (await lookAtStories(t, now))) {
    const again = await read();
    if (!("error" in again)) lines = again.lines;
  }
  const { keyLost, known, input } = await turnOf(t, settings, lines, now);
  // Core dmAiTurn, the same steps as Try a test message: an opt-out stops it
  // before the model. Everything else goes through the model, the code rules,
  // the name guard and the automated-assistant line, and comes back as one decision.
  const turn = await dmAiTurn({ ...input, text: chat.lastIn.text, rules: origin === "auto", event: "message", needsDisclosure: () => needsDisclosure(threadId) }).catch((e: unknown) => ({
    step: "error" as const,
    error: e,
    forced: (e as { forced?: { code: string; why: string; urgent?: boolean } } | null)?.forced,
  }));
  if (turn.step === "error") {
    // What went wrong, by its kind and in plain words (core dmAiError): a row and an alert never hold what the SDK answered.
    const kind = keyLost ? "key" : dmAiErrorKind(turn.error);
    const reason = keyLost ? KEY_LOST : DM_AI_ERROR_TEXT[kind];
    if (kind === "other") console.error("[ai] turn", t.id, msg(turn.error));
    const stops = dmAiErrorStops(kind);
    if (stops) {
      // The key cannot be read or was refused, it reached its spend limit, or its billing has a problem: a person has to fix it.
      await keyAlert(t, reason);
      // The AI stopped answering on its own: the owner is told, once a day for the brand.
      if (origin === "auto" && (await inTurn(t.dmAccount.clientId, () => firstToday(t.dmAccount.client.agencyId, `dm_ai_text:ai_stopped:${t.dmAccount.clientId}`, now)))) await alertOwner(t, "ai_stopped", t.aiLabel, now, false);
    }
    // A person who asked for the draft reads why there is none. A chat with a no-reply label gets nothing.
    if (origin !== "auto" || noReply) return finish({ status: "failed", reason });
    // The code had already decided that a person takes over (a handoff rule, a photo, a source that is down):
    // the chat goes to the team for that, with no line to the customer.
    if (turn.forced) {
      await handOff(t, turn.forced.code, turn.forced.why, now, turn.forced.urgent);
      return finish({ status: "handoff", kind: "handoff", reason: turn.forced.why });
    }
    if (stops) {
      // The AI is stopped: the chat goes to Needs you with no text of its own (the one text of the day went out above).
      await prisma.dmThread.update({ where: { id: t.id }, data: { aiHandoffAt: now, aiHandoffReason: `ai_stopped: ${reason}`.slice(0, 120), aiAlertAt: null } });
      await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "thread" });
      return finish({ status: "handoff", kind: "handoff", reason });
    }
    // Too busy: their message is not burned. The row gives up its name, and a later tick tries again (triesOf).
    if (kind === "busy" && tries.n + 1 < TRIES && !tooLate(now.getTime() + RETRY_MS)) return finish({ status: "failed", reason, forExternalId: tryName(lastId!, now) });
    // The last try, or an answer no later try would change: a person takes over. No line goes to the customer,
    // so a chat never gets a holding line for a try and another one for the next.
    await handOff(t, "no_answer", reason, now);
    return finish({ status: "handoff", kind: "handoff", reason });
  }
  // They asked not to be messaged: the AI and the DM automations stop in this chat.
  if (turn.step === "optout") {
    await prisma.dmThread.update({ where: { id: t.id }, data: { aiOff: true, pausedAt: now } });
    await prisma.dmAiDraft.updateMany({ where: { threadId: t.id, status: "queued" }, data: { status: "discarded", reason: DM_AI_OPT_OUT_WHY } });
    // When the model was the one that read the stop, its call is on the row, so the spend meter counts it.
    return finish({ ...(turn.written ? usageOf(turn.written) : {}), status: "skipped", reason: "Asked not to be messaged: AI and auto replies are off in this chat" });
  }
  // Core's name guard already ran: it holds the owner's surname, and lets through a customer whose own name holds it.
  const d = turn.decision;
  const row = { ...usageOf(turn.written), note: d.note || null, stage: d.stage };

  // What the chat is, what it learned, and whether a person takes over. A label a person set stays, a chat
  // the AI could not place gets none (and no handoff: their next message gets a fresh turn), and a fact
  // that is known is never replaced by an empty one.
  // ponytail: a fact carries no source message, so one the AI copied out of a message they later took back stays
  // on the chat (dm.ts clears the message itself, its note and its waiting reply). Keep facts per message if an
  // unsent message must take its facts with it.
  const learned = Object.fromEntries(Object.entries(d.facts).filter(([, v]) => v));
  const label = !t.aiLabelLocked && d.label && d.handoff !== "unsure" ? d.label : null;
  const handed = d.action === "handoff" && origin === "auto";
  // The label lands only where no person locked one: the lock is in the where of the statement that writes it,
  // so one a person set while the model was writing is never overwritten.
  const labeled = !!label && (await prisma.dmThread.updateMany({ where: { id: t.id, aiLabelLocked: false }, data: { aiLabel: label } })).count > 0;
  const thread: Prisma.DmThreadUpdateInput = {
    ...(Object.keys(learned).length ? { aiFacts: { ...known, ...learned } } : {}),
    // The code first, then why: Needs you shows the line, and the text to the owner needs the code.
    ...(handed ? { aiHandoffAt: now, aiHandoffReason: [d.handoff, d.reason].filter(Boolean).join(": ").slice(0, 120), aiAlertAt: null } : {}),
  };
  if (Object.keys(thread).length) await prisma.dmThread.update({ where: { id: t.id }, data: thread });
  if (labeled || Object.keys(thread).length) await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "thread" });
  const native = t.source === "native";
  // A reply, a thanks, or the holding line of a handoff. Autopilot sends it DM_AI_REPLY_WAIT_MS after their message, or at once when writing took longer; everything else waits for a person.
  const autopilot = origin === "auto" && settings.mode === "autopilot";
  // C2: the owner is texted the moment the handoff is stored, not after the holding line went out. Q19: the
  // text says they got the business number only when a line that goes out in this turn holds one.
  const code = d.handoff === "none" ? "other" : d.handoff;
  // The reply never waits for that text (its link may take 12 seconds): the row is finished first, then the text is waited for.
  const told = !handed
    ? // Speed to lead: the owner hears of an investor the moment the AI sees one, once, not only when the chat is handed over.
      origin === "auto" && d.action === "reply" && labeled && label === "investor" && t.aiLabel !== "investor" && !t.aiAlertAt
      ? alertOwner(t, "investor", label, now)
      : null
    : inTurn(t.dmAccount.clientId, async () => {
        if (await textsOwner(t, code, now, turn.urgent)) await alertOwner(t, code, labeled ? label : t.aiLabel, now, true, native && autopilot && d.bubbles.some((b) => PHONE_RE.test(b)));
      }).catch((e: unknown) => console.error("[ai] owner alert", t.id, msg(e)));
  const done = async (data: Parameters<typeof finish>[0]) => {
    const out = await finish(data);
    await told;
    return out;
  };

  if (origin === "auto" && d.react && d.action !== "handoff" && !(await likedToday(t.id, now))) await queueLike(t, chat.lastIn, d.react, settings);

  // A thanks line and the holding line of a handoff are for native Instagram chats only. Everywhere else
  // a thanks sends nothing and a handoff stays quiet, as before. At most one thanks per chat in 24 hours.
  // A thanks is the AI's own line or nothing (C21): a person who asked for a draft gets "No reply needed".
  const noThanks =
    d.action !== "thanks"
      ? null
      : !native || origin !== "auto"
        ? "No reply needed"
        : (await prisma.dmAiDraft.findFirst({ where: { threadId: t.id, kind: "thanks", createdAt: { gt: new Date(now.getTime() - DAY) } }, select: { id: true } }))
          ? "Already thanked them in the last 24 hours"
          : null;
  if (d.action === "ignore" || noThanks) {
    return done({ ...row, status: "skipped", reason: noThanks ?? (d.handoff === "unsure" ? d.reason : d.reason ? `No reply needed: ${d.reason}` : "No reply needed") });
  }
  if (d.action === "handoff" && !(native && d.bubbles.length)) return done({ ...row, status: "handoff", kind: "handoff", reason: d.reason });
  // On drafts only a thanks is discarded: it is never left as a draft for a person (C21).
  const lost = d.action === "thanks" && !autopilot;
  return done({
    ...row,
    status: autopilot ? "queued" : lost ? "discarded" : "draft",
    kind: d.action,
    asked: d.asked,
    bubbles: dmAiOneMessage(d.bubbles),
    reason: lost ? "Drafts only: a thanks line is sent on autopilot or not at all" : d.book ? DM_AI_BOOK_WHY : d.reason || null,
    sendAt: autopilot ? new Date(Math.max(chat.lastIn.at.getTime() + dmAiDelayMs(settings), now.getTime())) : null,
  });
}

const isFollow = (kind: string) => kind.startsWith("follow");
/** A row that used up a free answer from the ebook says so whatever else is said about it: turnOf counts those, also when a person sends the draft. */
const keptWhy = (d: { reason: string | null }, why = ""): string | null => (d.reason?.startsWith(DM_AI_BOOK_WHY) ? [DM_AI_BOOK_WHY, why].filter(Boolean).join(". ") : why || null);
/** The follow-ups this chat got since they last wrote. Both sent: no more until they write back. */
const followsSent = (t: { id: string; lastInboundAt: Date | null }) =>
  prisma.dmAiDraft.count({ where: { threadId: t.id, kind: { startsWith: "follow" }, status: "sent", ...(t.lastInboundAt ? { sentAt: { gt: t.lastInboundAt } } : {}) } });
/** How far ahead of its time a tick takes a reply: it waits out the rest, so the first bubble leaves on its second. */
const SEND_AHEAD_MS = 6_000;
/** A row left mid-write or mid-send this long was dropped by a crash or a restart. */
const STUCK_MS = 2 * 60_000;
/** The typing dots, at most 1.5 seconds a bubble: a fast answer counts for more than a long show of typing. */
const typingMs = (text: string) => Math.min(1500, 600 + text.length * 35);

/** Their silence outlasted the follow-ups: the chat is labeled "Went quiet", unless a person set its label. An investor stays one: the investor steps go by the label when they come back. */
async function wentQuiet(t: ThreadRow): Promise<void> {
  if (t.aiLabel === "investor") return;
  // The lock is in the where: a label a person set since the chat was loaded stays.
  const set = await prisma.dmThread.updateMany({ where: { id: t.id, aiLabelLocked: false }, data: { aiLabel: "quiet" } });
  if (set.count) await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "thread" });
}

/**
 * After a send: a reply that asked something arms follow-up 1, and follow-up
 * 1 arms 2 (core dmAiFollowAt). The row holds no words yet: they are written
 * when it is due. One row per step of a chain (unique on the message it
 * follows), so a retry never arms a step twice. No time left for the next
 * one, or the second one sent: the chain is over and the chat went quiet. A
 * chat that already had its two since they last wrote gets no more.
 */
async function armFollow(t: ThreadRow, d: DmAiDraft, sentAt: Date): Promise<void> {
  // Only a reply that asked something starts a chain, and only a follow-up continues one: never a thanks or a holding line.
  const step = d.kind === "reply" ? (d.asked ? 1 : 0) : isFollow(d.kind) ? Number(d.kind.slice(-1)) + 1 : 0;
  if (!step) return;
  const had = (await followsSent(t)) >= DM_AI_FOLLOW_MS.length;
  if (had && step === 1) return;
  const due = had || step > DM_AI_FOLLOW_MS.length ? null : dmAiFollowAt(step as 1 | 2, sentAt, t.windowEndsAt);
  if (!due) return wentQuiet(t);
  await prisma.dmAiDraft
    .create({ data: { dmAccountId: t.dmAccountId, threadId: t.id, forExternalId: `${d.forExternalId.split("#")[0]}#follow${step}`, status: "queued", origin: "auto", kind: `follow${step}`, sendAt: due } })
    .catch((e: unknown) => {
      if (!isUniqueViolation(e)) throw e;
    });
}

/**
 * The words of a follow-up, written when it is due so it reads the chat as it
 * is now. The AI's own line must still be the last word, and only a reply
 * goes out: anything else the model picks ends the chain. A nudge learns
 * nothing, so its label, facts and stage are not written.
 */
async function writeFollow(
  t: ThreadRow,
  d: DmAiDraft,
  settings: DmAiSettings,
  now: Date,
): Promise<{ bubbles: string[]; row: Prisma.DmAiDraftUpdateInput } | { drop: string; status: "discarded" | "failed"; row?: Prisma.DmAiDraftUpdateInput; quiet?: boolean }> {
  try {
    const chat = await chatOf(t, now);
    if ("error" in chat) return { drop: chat.error, status: "failed" };
    // Their own answer was caught before this (the stale check and the gate). A line a person wrote since is caught here.
    if (chat.lines.at(-1)?.owner) return { drop: "A person replied", status: "discarded" };
    const { input } = await turnOf(t, settings, chat.lines, now);
    const turn = await dmAiTurn({ ...input, text: null, rules: false, event: d.kind as DmAiEvent, needsDisclosure: () => false });
    if (turn.step !== "model") return { drop: turn.reason, status: "discarded" };
    const decision = turn.decision;
    const row = usageOf(turn.written);
    if (decision.action !== "reply" || !decision.bubbles.length) return { drop: "The AI wrote no follow-up", status: "discarded", row, quiet: true };
    return { bubbles: dmAiOneMessage(decision.bubbles), row };
  } catch (e) {
    // A nudge is not tried again: in plain words (core dmAiError), never what the SDK answered.
    console.error("[ai] follow-up", t.id, msg(e));
    return { drop: `The follow-up could not be written: ${DM_AI_ERROR_TEXT[dmAiErrorKind(e)]}`, status: "failed" };
  }
}

/**
 * Why a follow-up that was just written may not go out after all, from the
 * rows as they are now (the chat's and the account's, both read again): they
 * wrote back, a gate closed, or a person wrote the last line.
 */
async function followLate(t: ThreadRow, base: string, now: Date): Promise<string | null> {
  const newest = await newestIn(t.id);
  if (newest && newest.externalId !== base) return "They wrote back";
  const settings = dmAiSettingsOf(t.dmAccount.aiSettings as unknown as Record<string, unknown> | null);
  const why = dmAiNoFollow(await contextOf(t, settings, now, null), t.aiLabel);
  if (why) return why;
  const chat = await chatOf(t, now);
  return !("error" in chat) && chat.lines.at(-1)?.owner ? "A person replied" : null;
}

/**
 * One due like: the reaction goes on their message, and the Inbox shows it
 * there. It is no answer: the chat stays where it was, so a like never takes
 * a question that still waits out of Needs you.
 */
async function sendLike(t: ThreadRow, d: DmAiDraft, mid: string, clock: () => Date, finish: (data: Prisma.DmAiDraftUpdateInput) => Promise<unknown>): Promise<boolean> {
  const token = tokenOf(t.dmAccount)!;
  let emoji: string;
  try {
    // Asked of Instagram first, because our own rows cannot tell: a story reply with no text can be a voice note it
    // does not show, and a reaction tapped on the phone is on no row when the message came in by a sync.
    const m = await igMessage(token, mid);
    const no = m.is_unsupported
      ? "Instagram does not show what they sent: a person has to look"
      : m.reactions?.data?.some((r) => r.users?.some((u) => u.id === t.dmAccount.externalId))
        ? "A person reacted to it already"
        : null;
    if (no) {
      await finish({ status: "discarded", reason: no, sendAt: null });
      return false;
    }
    emoji = await igReact(token, t.contact.externalId, mid, d.bubbles[0]!);
  } catch (e) {
    if (e instanceof InstagramError && e.tokenInvalid) await markRevoked(t.dmAccount, e.message);
    await finish({ status: "failed", reason: msg(e), sendAt: null });
    return false;
  }
  await finish({ status: "sent", sentHow: "auto", sentAt: clock(), bubbles: [emoji] });
  const on = await prisma.dmMessage.findUnique({ where: { threadId_externalId: { threadId: t.id, externalId: mid } }, select: { id: true, reactions: true } });
  if (on) {
    await prisma.dmMessage.update({ where: { id: on.id }, data: { reactions: { ...(on.reactions as Record<string, string> | null), you: emoji } } });
    await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, messageId: on.id, kind: "reaction" });
  }
  return true;
}

/**
 * Autopilot rows whose time has come, native Instagram: taken up to 6 seconds
 * early and waited out, then (C20) the chat is read from Instagram and every
 * gate is checked, and only then the typing dots and the send. A follow-up is
 * written here, at its time. TikTok rows go to sendTikTok.
 *
 * The chats of a tick go side by side, and in a chat a like beside its reply, so
 * the reply does not wait for it. The other rows of a chat go in order. Ticks may overlap: a row is leased before anything is
 * done with it, so one slow chat never holds up another.
 */
export async function sendDueDrafts(now = new Date()): Promise<number> {
  // The time as the tick goes on: the time it was given, plus what has passed since.
  const started = Date.now();
  const clock = () => new Date(now.getTime() + Date.now() - started);
  const stuck = { status: { in: ["writing", "sending"] }, updatedAt: { lt: new Date(now.getTime() - STUCK_MS) } };
  // A reply that was still being written when the worker stopped is tried again, like one Claude was too busy for:
  // a try row takes the place of its claim, and the claim goes, so a writer that is somehow still alive cannot
  // finish it into a second reply. Never a row that was sending: its words may have left, and nothing is said twice.
  for (const d of await prisma.dmAiDraft.findMany({ where: { ...stuck, status: "writing", origin: "auto" }, take: 50, select: { id: true, dmAccountId: true, threadId: true, forExternalId: true } })) {
    if (d.forExternalId.includes("#")) continue;
    await prisma.dmAiDraft
      .create({ data: { dmAccountId: d.dmAccountId, threadId: d.threadId, forExternalId: tryName(d.forExternalId, now), status: "failed", origin: "auto", reason: STOPPED } })
      .catch((e: unknown) => {
        if (!isUniqueViolation(e)) throw e;
      });
    await prisma.dmAiDraft.delete({ where: { id: d.id } });
  }
  await prisma.dmAiDraft.updateMany({ where: stuck, data: { status: "failed", reason: STOPPED, sendAt: null } });
  const due = await prisma.dmAiDraft.findMany({
    where: { status: "queued", sendAt: { lte: new Date(now.getTime() + SEND_AHEAD_MS) } },
    orderBy: { sendAt: "asc" },
    take: 20,
    select: { id: true, kind: true, threadId: true },
  });
  // A follow-up waits for the model: the replies of this tick go first.
  due.sort((a, b) => Number(isFollow(a.kind)) - Number(isFollow(b.kind)));
  let sent = 0;
  const one = async (id: string): Promise<void> => {
    // The lease: another tick seeing it now skips it.
    const took = await prisma.dmAiDraft.updateMany({ where: { id, status: "queued" }, data: { status: "sending" } });
    if (!took.count) return;
    const d = await prisma.dmAiDraft.findUniqueOrThrow({ where: { id } });
    let t = await loadThread(d.threadId);
    if (!t) return;
    const settings = dmAiSettingsOf(t.dmAccount.aiSettings as unknown as Record<string, unknown> | null);
    const finish = (data: Prisma.DmAiDraftUpdateInput) => prisma.dmAiDraft.update({ where: { id }, data });
    const tiktok = t.dmAccount.platform === "tiktok";
    const follow = isFollow(d.kind);
    // Wait out what is left of its time, less the typing, so the first bubble leaves on its second.
    const wait = (d.sendAt?.getTime() ?? 0) - clock().getTime() - (!tiktok && !follow && settings.typing ? typingMs(d.bubbles[0] ?? "") : 0);
    if (wait > 0) await pause(wait);
    const at = clock();
    if (tiktok) {
      if (await sendTikTok(t, d, settings, at, finish)) sent++;
      return;
    }
    // What Instagram holds, before anything else: not knowing whether the owner answered is not a yes. A reply
    // or a holding line then waits for a person; a thanks, a like or a follow-up is never left as a draft (C21).
    // The last few messages are enough here and come faster: what is older is stored.
    const reads = Date.now();
    if (!(await pullChat(t, 5))) {
      const keep = d.kind === "reply" || d.kind === "handoff";
      await finish({ status: keep ? "draft" : "discarded", reason: keptWhy(d, `Could not read the chat on Instagram before sending${keep ? ": left as a draft" : ""}`), sendAt: null });
      return;
    }
    const readIn = Date.now() - reads;
    t = (await loadThread(d.threadId)) ?? t;
    // The message it answers (for a follow-up, the one its question answered).
    const base = d.forExternalId.split("#")[0]!;
    // They took that message back while this waited: nothing is said to a message that is gone.
    if ((await prisma.dmMessage.findUnique({ where: { threadId_externalId: { threadId: t.id, externalId: base } }, select: { unsentAt: true } }))?.unsentAt) {
      await finish({ status: "discarded", reason: "They took the message back", sendAt: null });
      return;
    }
    // The holding line of a handoff: the chat is already with the team, so no fresh turn would come for a
    // newer message, and "handed to the team" is the one gate that must not stop it. Every other gate holds.
    const holding = d.kind === "handoff";
    const like = d.kind === "like";
    // No fresh turn would read a STOP they wrote after the handoff, so it is read here: the same stop as in
    // draftThread, anywhere in what they wrote since our last message.
    const said = holding ? await chatOf(t, at) : null;
    if (said && !("error" in said) && dmAiOptOutIn(said.lines)) {
      await prisma.dmThread.update({ where: { id: t.id }, data: { aiOff: true, pausedAt: now } });
      await prisma.dmAiDraft.updateMany({ where: { threadId: t.id, status: "queued" }, data: { status: "discarded", reason: DM_AI_OPT_OUT_WHY } });
      await finish({ status: "discarded", reason: DM_AI_OPT_OUT_WHY, sendAt: null });
      return;
    }
    // They wrote again while it waited: this answer is stale, and the next tick writes a fresh one. For a
    // follow-up it is the answer it was waiting for.
    const newest = await newestIn(t.id);
    if (!holding && newest && newest.externalId !== base) {
      await finish({ status: "discarded", reason: follow ? "They wrote back" : WROTE_AGAIN });
      return;
    }
    const ctx = await contextOf(t, settings, at, follow || holding || like ? null : base);
    if (ctx.automationSending) {
      await finish({ status: "queued", sendAt: new Date(at.getTime() + 1000) });
      return;
    }
    if (follow) {
      // A follow-up that may not go out is dropped, whatever the reason: paused, handed off, AI off, the kill switch, a no-reply label.
      const why = !DM_AI_FOLLOW_MS.length
        ? "Follow-ups are off: the AI never texts twice in a row"
        : (await followsSent(t)) >= DM_AI_FOLLOW_MS.length
          ? "Two follow-ups went out since they last wrote"
          : dmAiNoFollow(ctx, t.aiLabel);
      if (why) {
        await finish({ status: "discarded", reason: why, sendAt: null });
        return;
      }
    } else {
      // A like is no message, so the daily cap does not count it or stop it.
      const gate = holding ? { ...ctx, thread: { ...ctx.thread, aiHandoffAt: null } } : like ? { ...ctx, sentToday: 0 } : ctx;
      const block = dmAiNoSend(gate);
      if (block) {
        // A thanks or a like that cannot go out is discarded, never kept as a draft for a person (C21).
        await finish({ status: d.kind === "thanks" || like ? "discarded" : block.keep === "draft" ? "draft" : "skipped", reason: keptWhy(d, block.reason), sendAt: null });
        // Only the daily cap stands in the way: the owner is told, the first time in a day for the account.
        const { client, id: account } = t.dmAccount;
        if (!dmAiNoSend({ ...gate, sentToday: 0 }) && (await inTurn(t.dmAccount.clientId, () => firstToday(client.agencyId, `dm_ai_text:daily_cap:${account}`, at)))) await alertOwner(t, "daily_cap", t.aiLabel, at, false);
        return;
      }
    }
    if (like) {
      if (await sendLike(t, d, base, clock, finish)) sent++;
      return;
    }
    let bubbles = d.bubbles;
    let written: Prisma.DmAiDraftUpdateInput = {};
    if (follow) {
      const w = await writeFollow(t, d, settings, at);
      if ("drop" in w) {
        await finish({ ...w.row, status: w.status, reason: w.drop, sendAt: null });
        if (w.quiet) await wentQuiet(t);
        return;
      }
      // The model took its time, and nothing was read while it wrote. Their answer, a STOP or the owner's own
      // reply that came in meanwhile is on the stored rows by now (the webhook and the echo write there), so
      // the chat and every gate are read once more: a follow-up goes out only if nobody wrote in between.
      t = (await loadThread(d.threadId)) ?? t;
      const late = await followLate(t, base, clock());
      if (late) {
        await finish({ ...w.row, status: "discarded", reason: late, sendAt: null });
        return;
      }
      bubbles = w.bubbles;
      written = w.row;
    }
    // C18: the words and the moment the send starts are on the row before the first one leaves, so the echo
    // Instagram sends back for it is known as the AI's own (dm.ts isOwnSend) and is never read as the owner.
    await finish({ ...written, bubbles, sentAt: clock() });
    const token = tokenOf(t.dmAccount)!;
    const recipientId = t.contact.externalId;
    const mids: string[] = [];
    let sentIn = 0;
    // C20: "we spoke last" only if they have not written since the check. A message of theirs that came in
    // while this one went out keeps the chat on their side, and the next tick answers it.
    const { id: threadId, lastInboundAt } = t;
    const spoke = (text: string) => prisma.dmThread.updateMany({ where: { id: threadId, lastInboundAt }, data: { lastMessageAt: clock(), lastPreview: previewOf(text, []), lastDirection: "out" } });
    try {
      for (const [k, text] of bubbles.entries()) {
        if (settings.typing) {
          // A reply that is late already shows no dots: asking Instagram for them takes half a second too.
          const dots = k || follow ? typingMs(text) : Math.min(typingMs(text), (d.sendAt?.getTime() ?? 0) - clock().getTime());
          if (dots > 0) await Promise.all([igTyping(token, recipientId).catch(() => undefined), pause(dots)]);
        } else if (k) await pause(800);
        // They wrote once more during the dots: one answer to both, not two in a row.
        if (!k && !holding && (await newestIn(t.id))?.externalId !== newest?.externalId) {
          await finish({ status: "discarded", reason: follow ? "They wrote back" : WROTE_AGAIN, sentAt: null });
          return;
        }
        const leaves = Date.now();
        const mid = await igSend(token, { recipientId, text });
        sentIn += Date.now() - leaves;
        // Named at once, before anything is awaited: its echo is the AI's own whenever it comes (dm.ts isOwnSend).
        sentByAi(mid);
        mids.push(mid);
        await prisma.dmMessage.upsert({
          where: { threadId_externalId: { threadId: t.id, externalId: mid } },
          create: { threadId: t.id, externalId: mid, direction: "out", text, status: "sent", sentAt: clock() },
          update: {},
        });
      }
    } catch (e) {
      if (e instanceof InstagramError && e.tokenInvalid) await markRevoked(t.dmAccount, e.message);
      const windowClosed = e instanceof InstagramError && e.windowClosed;
      if (mids.length) await spoke(bubbles[mids.length - 1]!);
      await finish({
        status: mids.length ? "sent" : windowClosed ? "skipped" : "failed",
        sentHow: mids.length ? "auto" : null,
        sentAt: mids.length ? at : null,
        messageExternalId: mids[0] ?? null,
        reason: keptWhy(d, `${mids.length ? `Sent ${mids.length} of ${bubbles.length}: ` : ""}${msg(e)}`),
      });
      return;
    }
    await spoke(bubbles[bubbles.length - 1] ?? "");
    await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "out" });
    if (d.stage && d.stage !== t.contact.stage) await prisma.dmContact.update({ where: { id: t.contactId }, data: { stage: d.stage } });
    const sentAt = clock();
    await finish({ status: "sent", sentHow: "auto", sentAt, messageExternalId: mids[0] ?? null, reason: keptWhy(d) });
    sent++;
    // How long they waited, in the log: no names, no words.
    const asked = follow ? null : (await prisma.dmMessage.findUnique({ where: { threadId_externalId: { threadId: t.id, externalId: base } }, select: { sentAt: true } }))?.sentAt;
    if (asked) console.log(`[ai] ${d.kind} out ${secs(sentAt.getTime() - asked.getTime())} after their message (picked up at ${secs(d.createdAt.getTime() - asked.getTime())}, chat read in ${secs(readIn)}, sent in ${secs(sentIn)})`);
    // What it arms comes after the send is on its row: a failure here never turns a sent message into a failed one.
    await armFollow(t, d, sentAt);
  };
  const chats = new Map<string, string[]>();
  for (const d of due) {
    const lane = d.kind === "like" ? `${d.threadId} like` : d.threadId;
    chats.set(lane, [...(chats.get(lane) ?? []), d.id]);
  }
  await Promise.all(
    [...chats].map(async ([threadId, ids]) => {
      try {
        for (const id of ids) await one(id);
      } catch (e) {
        console.error("[ai] send", threadId, msg(e));
      }
    }),
  );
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
    await finish({ status: "draft", reason: keptWhy(d, "Zernio cannot reach this TikTok chat: left as a draft"), sendAt: null });
    return false;
  }
  let messages: Awaited<ReturnType<ZernioProvider["conversationMessages"]>>;
  try {
    messages = await z.conversationMessages(t.externalId, accountId, 50);
  } catch (e) {
    await finish({ status: "draft", reason: keptWhy(d, "Could not read the TikTok chat before sending: left as a draft"), sendAt: null });
    console.error("[ai] tiktok read", t.id, msg(e));
    return false;
  }
  const newestIn = [...messages].filter((m) => m.direction === "incoming").sort((a, b) => Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? ""))[0];
  if (newestIn && newestIn.id !== d.forExternalId) {
    await finish({ status: "discarded", reason: WROTE_AGAIN });
    return false;
  }
  const state = tiktokThreadState(messages);
  const w = tiktokWindow(state.lastInboundAt, state.outSince, now);
  const block = dmAiNoSend(await contextOf(t, settings, now, null, { lastInboundAt: state.lastInboundAt, lastDirection: state.lastDirection, repliesLeft: w.left }));
  if (block) {
    await finish({ status: block.keep === "draft" ? "draft" : "skipped", reason: keptWhy(d, block.reason), sendAt: null });
    return false;
  }
  if (w.left < d.bubbles.length) {
    await finish({ status: "draft", reason: keptWhy(d, `Only ${w.left} of TikTok's 10 replies left: left as a draft`), sendAt: null });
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
      reason: keptWhy(d, `${ids.length ? `Sent ${ids.length} of ${d.bubbles.length}: ` : ""}${why}`),
    });
    return false;
  }
  const last = d.bubbles[d.bubbles.length - 1] ?? "";
  await prisma.dmThread.update({ where: { id: t.id }, data: { lastMessageAt: new Date(), lastPreview: previewOf(last, []), lastDirection: "out" } });
  await publishDmEvent({ clientId: t.dmAccount.clientId, threadId: t.id, kind: "out" });
  if (d.stage && d.stage !== t.contact.stage) await prisma.dmContact.update({ where: { id: t.contactId }, data: { stage: d.stage } });
  await finish({ status: "sent", sentHow: "auto", sentAt: now, messageExternalId: ids[0] ?? null, reason: keptWhy(d) });
  return true;
}

/**
 * Native Instagram chats that went quiet on accounts with AI replies on, and
 * whose newest message has no row yet. This is the launch catch-up too
 * (DESIGN 4.5): when an account is turned on, every chat whose last message
 * is theirs and under 24 hours old is picked, and its reply is due at once.
 */
// ponytail: 8 chats at a time, so a rush of leads never sends the model more calls than its rate limit takes. Raise it if chats wait in line.
const WRITE_AT_ONCE = 8;
/** The chats being written for, so a tick that overlaps the last one leaves them alone. */
const writing = new Set<string>();
/** tiktok false: only the native chats. Each TikTok chat that waits is read from Zernio on every pass, so the worker passes over them less often. */
export async function draftQuietThreads(now = new Date(), withTiktok = true): Promise<number> {
  // Raw, for two things Prisma's filters cannot say. C25: a message that came while a person had the chat
  // (before the pause ran out) is never answered late, only one written after it. C19: a chat whose newest
  // message already has a row (answered, skipped, failed, waiting) is not picked again on every tick. Their
  // newest message is the newest one still there, as chatOf reads it: a chat that holds only messages they
  // took back is not picked, and one they took back after a real one does not hide that one's row.
  const threads = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT t."id"
    FROM "DmThread" t
    JOIN "DmAccount" a ON a."id" = t."dmAccountId"
    JOIN "DmAiSettings" s ON s."dmAccountId" = a."id"
    WHERE t."source" = 'native'
      AND t."lastDirection" = 'in'
      AND t."status" <> 'done'
      AND t."pausedAt" IS NULL
      AND t."aiOff" = false
      AND t."aiHandoffAt" IS NULL
      AND t."lastInboundAt" <= ${new Date(now.getTime() - DM_AI_QUIET_MS)}
      AND t."lastInboundAt" > ${new Date(now.getTime() - DM_WINDOW_MS)}
      AND t."windowEndsAt" > ${now}
      AND (t."aiPausedUntil" IS NULL OR t."lastInboundAt" > t."aiPausedUntil")
      AND a."transport" = 'native'
      AND a."status" = 'active'
      AND a."platform" = 'instagram'
      AND s."enabled" = true
      AND EXISTS (
        SELECT 1 FROM "DmMessage" m
        WHERE m."threadId" = t."id" AND m."direction" = 'in' AND m."unsentAt" IS NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM "DmAiDraft" d
        WHERE d."threadId" = t."id"
          AND d."forExternalId" = (
            SELECT m."externalId" FROM "DmMessage" m
            WHERE m."threadId" = t."id" AND m."direction" = 'in' AND m."unsentAt" IS NULL
            ORDER BY m."sentAt" DESC, m."id" DESC
            LIMIT 1
          )
      )
    ORDER BY t."lastInboundAt" ASC
    LIMIT 100`;
  // TikTok through Zernio (TT1): the same quiet chats inside its 48 hour window, and only
  // messages after AI replies were turned on (draftThread checks enabledAt; this narrows the read).
  const tiktok = !withTiktok ? [] : await prisma.dmThread.findMany({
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
  // A chat that turns out to need nothing frees its place at once, so old ones never keep a new lead waiting.
  const next = async (): Promise<void> => {
    for (let t = threads.shift(); t; t = threads.shift()) {
      if (writing.has(t.id)) continue;
      if (writing.size >= WRITE_AT_ONCE) return;
      writing.add(t.id);
      try {
        if (await draftThread(t.id, "auto", now)) n++;
      } catch (e) {
        console.error("[ai] draft", t.id, msg(e));
      } finally {
        writing.delete(t.id);
      }
    }
  };
  await Promise.all(Array.from({ length: WRITE_AT_ONCE }, next));
  return n;
}

/**
 * Keeps the long part of the prompt ready at Claude for every brand that
 * answers on its own, so the first lead after a quiet hour waits no longer
 * than the next one. It goes out when that part was not used for 45 minutes or
 * is not the same any more (a car was booked, a new day, another Claude key, a
 * new version of the worker). The prompt is the one of a real turn, built on the brand's newest
 * chat with none of it in the request. Nothing is written or sent.
 */
// ponytail: what it costs (a fifth of a cent when nothing changed, up to 8 cents when all of it did) is on no row, so the month's total does not count it.
export async function keepWarm(now = new Date()): Promise<number> {
  const accounts = await prisma.dmAccount.findMany({
    where: { platform: "instagram", transport: "native", status: "active", aiSettings: { is: { enabled: true, mode: "autopilot" } } },
    select: { clientId: true, threads: { orderBy: { lastMessageAt: "desc" }, take: 1, select: { id: true } } },
  });
  let n = 0;
  for (const [clientId, id] of new Map(accounts.flatMap((a) => a.threads.map((x) => [a.clientId, x.id] as const)))) {
    try {
      const t = await loadThread(id);
      if (!t || (await killedAt(t.dmAccount.client.agencyId))) continue;
      const lines: DmAiLine[] = [{ direction: "in", text: "hi" }];
      const { keyLost, input } = await turnOf(t, dmAiSettingsOf(t.dmAccount.aiSettings as unknown as Record<string, unknown> | null), lines, now);
      if (keyLost) continue;
      const write = async (prompt: DmAiPrompt, apiKey?: string): Promise<DmAiWritten> => {
        const part = cachedPart(prompt, apiKey);
        const last = warmed.get(clientId);
        if (last?.part === part && Date.now() - last.at < WARM_MS) return NOTHING;
        const w = await writer(prompt, apiKey, true);
        warmed.set(clientId, { part, at: Date.now() });
        console.log(`[ai] kept ready: ${w.cacheReadTokens} tokens were, ${w.cacheWriteTokens} are new`);
        n++;
        return NOTHING;
      };
      await dmAiTurn({ ...input, label: null, facts: {}, onBackup: undefined, write, text: "hi", rules: false, event: "message", needsDisclosure: () => false });
    } catch (e) {
      // A key that is refused or out of credit is told by the reply that needs it.
      console.error("[ai] keep ready", clientId, msg(e));
    }
  }
  return n;
}

/**
 * What the stories of every account that answers on its own show, looked up
 * while they are up and before anyone replies to one: the first person who
 * does then waits no longer than the next.
 */
export async function lookAtNewStories(now = new Date()): Promise<void> {
  const accounts = await prisma.dmAccount.findMany({
    where: { platform: "instagram", transport: "native", status: "active", aiSettings: { is: { enabled: true, mode: "autopilot" } } },
    include: { client: { include: { dmAiBrand: true } } },
  });
  for (const a of accounts) {
    const token = tokenOf(a);
    if (!token || (await killedAt(a.client.agencyId))) continue;
    try {
      await lookAhead({ dmAccountId: a.id, dmAccount: a }, await igStories(token), now);
    } catch (e) {
      // A token that no longer works is told by the reply that needs it.
      console.error("[ai] stories", a.id, msg(e));
    }
  }
}

/** One beat, for the checks: send what is due first (it is older), then write for chats that went quiet. The worker runs the two on their own timers (C16). */
export async function aiTick(now = new Date()): Promise<void> {
  await sendDueDrafts(now);
  await draftQuietThreads(now);
}
