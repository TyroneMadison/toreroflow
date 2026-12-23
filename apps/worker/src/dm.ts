import { decryptSecret, encryptSecret, getPrisma, Prisma, publishDmEvent, pullZernioThreads, type DmAccount, type ZernioDmReader } from "@toreroflow/db";
import { DM_WINDOW_MS, dmAiSettingsOf } from "@toreroflow/core";
import {
  igConversations,
  igLastMessage,
  igProfile,
  igRefreshToken,
  InstagramError,
  parseComments,
  parseWebhook,
  previewOf,
  type IgEvent,
} from "@toreroflow/publishers";
import { handleMessage, onTokenRefused, pruneRuns, runCommentAutomations, type InboundMessage } from "./automations";

/**
 * Native Instagram DMs, the worker half (F2): webhook deliveries into threads
 * and messages, the missed-DM sync, and the token refresh.
 *
 * Every path writes through ingest(), so a message the webhook brought, the
 * sync found and our own send recorded are the same row (unique per thread
 * and platform message id) however many of them see it, in whatever order.
 * Ported from fewchat (MIT, Copyright (c) 2026 Jason Cooperson).
 *
 * AI Responder (A1): a new outgoing message that is not one of our own sends
 * was typed by the owner in the Instagram app. On an account with AI replies
 * on, the AI then stays out of that chat for the hours set (12), and what it
 * had waiting is dropped. The webhook echo, the 5 minute sync and the look
 * before each AI send all come through here.
 */

const prisma = getPrisma();

type MessageEvent = Extract<IgEvent, { kind: "message" }>;

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** A token for an account, or null when there is none to use. */
function tokenOf(account: Pick<DmAccount, "accessTokenEnc" | "status">): string | null {
  if (!account.accessTokenEnc || account.status !== "active") return null;
  try {
    return decryptSecret(account.accessTokenEnc);
  } catch {
    return null;
  }
}

/**
 * C30: a person first mirrored through Zernio is stored under Zernio's id, so
 * their first native message would make a second row without their tags,
 * their opt-out or a pause. Their one mirrored row (same handle, or the handle
 * as the name Zernio gave) takes the IGSID, and everything on it carries over.
 * None, or two it could be: null, and a new row is made.
 */
async function adoptMirrored(account: DmAccount, igsid: string, username: string) {
  const found = await prisma.dmContact.findMany({
    where: {
      dmAccountId: account.id,
      threads: { some: { source: "zernio" }, none: { source: "native" } },
      OR: [{ handle: { equals: username, mode: "insensitive" } }, { handle: null, displayName: username }],
    },
    take: 2,
  });
  if (found.length !== 1) return null;
  try {
    return await prisma.dmContact.update({ where: { id: found[0]!.id }, data: { externalId: igsid, handle: username } });
  } catch (e) {
    if (isUniqueViolation(e)) return null;
    throw e;
  }
}

/** Why a reply that was waiting is dropped when they write once more before it leaves (aiReplies.ts). */
export const WROTE_AGAIN = "They wrote again before it went out";

/**
 * The ids of the messages the AI itself just sent: aiReplies.ts names each one
 * the moment Instagram gives it back, so its echo is known by its id, never
 * by its words. The owner typing the very words of an AI reply is the owner.
 */
// ponytail: in memory, the newest 500, because the sender and the echo hook run in this one process and a draft
// row holds only the id of its first message. Keep every id on the row if the two ever run apart.
const aiMids = new Set<string>();
export function sentByAi(mid: string): void {
  aiMids.add(mid);
  if (aiMids.size > 500) aiMids.delete(aiMids.values().next().value!);
}

/**
 * Whether a new outgoing message is one of our own sends coming back, not the
 * owner on his phone: the AI's (a message it just sent, by its id, or a draft
 * whose send has started within 2 minutes of it, C18, for an echo that comes
 * before Instagram has answered the send), or an automation's: a run that is
 * sending or did send within 2 minutes of it. A run that sent nothing (a
 * comment no automation matched) is never the sender.
 * Times count from the message's own time, so a late sync reads it the same.
 */
async function isOwnSend(account: DmAccount, threadId: string, ev: MessageEvent): Promise<"ai" | "automation" | null> {
  if (aiMids.has(ev.mid)) return "ai";
  const near = (ms: number) => ({ gt: new Date(ev.at.getTime() - ms), lt: new Date(ev.at.getTime() + ms) });
  const draft = await prisma.dmAiDraft.findFirst({ where: { threadId, status: "sending", sentAt: near(2 * 60_000) }, select: { id: true } });
  if (draft) return "ai";
  const run = await prisma.dmAutomationRun.findFirst({
    where: { dmAccountId: account.id, contactExternalId: ev.contactId, OR: [{ messageId: ev.mid }, { status: "queued", updatedAt: near(2 * 60_000) }, { sentAt: near(2 * 60_000) }] },
    select: { id: true },
  });
  return run ? "automation" : null;
}

/**
 * Which messages of a chat, oldest first, another automation on the account
 * wrote (an old keyword bot in a tool of its own: Instagram does not say who
 * sent an echo). A whole sentence within 5 seconds of theirs, and one more line
 * within 15 seconds of it, was typed by nobody. Minutes after such a line a
 * short one counts too ("Thats great."), and a long text that came faster than
 * a person types carries the line after it ("Any questions?"). ours: what the AI
 * sent. It is no bot's line, and one that lands between two of the bot's does
 * not make the second one the owner's.
 */
// ponytail: by the clock. On these accounts the old bot takes 2 to 5 seconds and the owner's fastest was 6. An owner
// whose sentence happens to land right behind theirs reads as a bot once: the next one he types counts. So does one
// he types within 15 seconds of the bot's, the AI's reply in between or not: the bot's own next line takes 7 to 11.
export function otherBot<T extends { direction: string; sentAt: Date; text: string | null }>(all: readonly T[], ours: (m: T) => boolean = () => false): boolean[] {
  const rows = all.filter((m) => m.direction !== "out" || !ours(m));
  const bot: boolean[] = [];
  let lastBotAt = -Infinity;
  const gapAt = (n: number) => (n > 0 ? rows[n]!.sentAt.getTime() - rows[n - 1]!.sentAt.getTime() : Infinity);
  // 100 characters and up, over 25 a second: nobody types that.
  const untyped = (n: number) => (rows[n]!.text ?? "").length >= Math.max(100, (gapAt(n) / 1000) * 25);
  rows.forEach((m, n) => {
    const before = rows[n - 1];
    const gap = gapAt(n);
    const is =
      m.direction === "out" &&
      !!before &&
      (before.direction === "in"
        ? gap <= 5_000 && ((m.text ?? "").length >= 25 || m.sentAt.getTime() - lastBotAt <= 10 * 60_000)
        : !!bot[n - 1] && gap <= 15_000 && (rows[n - 2]?.direction === "in" || untyped(n - 1)));
    if (is) lastBotAt = m.sentAt.getTime();
    bot.push(is);
  });
  const bots = new Set(rows.filter((_, n) => bot[n]));
  return all.map((m) => bots.has(m));
}

/**
 * Who wrote an outgoing message, and whose turn it is after it. An old keyword bot is not the owner: its lines must
 * not keep the AI out of the chat, and their message still waits for an answer. turn null: left as it is, because
 * the AI's own send says whose turn it is once it is done (aiReplies.ts), and a message of theirs may have come in between.
 */
async function writerOf(account: DmAccount, threadId: string, ev: MessageEvent): Promise<{ owner: boolean; turn: "in" | "out" | null }> {
  const own = await isOwnSend(account, threadId, ev);
  if (own) return { owner: false, turn: own === "ai" ? null : "out" };
  const last = await prisma.dmMessage.findMany({
    where: { threadId, sentAt: { lte: ev.at }, externalId: { not: ev.mid } },
    orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    take: 12,
    select: { direction: true, sentAt: true, text: true, externalId: true },
  });
  // The AI answers in seconds, so its reply can land in the middle of the bot's lines.
  const ours = await aiLines(threadId, last);
  const rows = [...last.reverse(), { direction: "out", sentAt: ev.at, text: ev.text, externalId: ev.mid }];
  const bot = otherBot(rows, (m) => ours.has(m.externalId));
  if (!bot.at(-1)) return { owner: true, turn: "out" };
  // Whose turn it is goes by the last line that is not the bot's: a message the AI answered already does not wait again.
  const waits = rows.filter((_, n) => !bot[n]).at(-1)?.direction === "in" && !!(await prisma.dmAiSettings.findUnique({ where: { dmAccountId: account.id } }))?.enabled;
  return { owner: false, turn: waits ? "in" : "out" };
}

/** Which of these messages the AI sent. */
async function aiLines(threadId: string, rows: ReadonlyArray<{ externalId: string }>): Promise<Set<string>> {
  const sent = await prisma.dmAiDraft.findMany({ where: { threadId, status: "sent", messageExternalId: { in: rows.map((m) => m.externalId) } }, select: { messageExternalId: true } });
  return new Set([...sent.map((d) => d.messageExternalId!), ...rows.map((m) => m.externalId).filter((id) => aiMids.has(id))]);
}

/**
 * A message of theirs that reached us after a newer one of ours: it still waits when all that came after it are
 * replies of the AI, which were written without it. A person who wrote after it has seen it.
 */
async function missedByAi(threadId: string, at: Date): Promise<boolean> {
  const after = await prisma.dmMessage.findMany({ where: { threadId, direction: "out", sentAt: { gte: at } }, select: { externalId: true }, take: 12 });
  const ours = after.length ? await aiLines(threadId, after) : null;
  return !!ours && after.every((m) => ours.has(m.externalId));
}

/**
 * The owner answered a chat himself (A1). What the AI had waiting from before
 * his message is dropped, and with "Pause when your team replies" on the AI
 * stays out for the hours set. That holds while the AI is off for the account
 * too, so turning it on never cuts into a chat a person has. An old message
 * the sync brings in pauses nothing: only a pause that ends in the future,
 * and later than the one already there, is written (C17).
 */
async function ownerReplied(account: DmAccount, thread: { id: string; aiPausedUntil: Date | null }, ev: MessageEvent): Promise<void> {
  const s = dmAiSettingsOf((await prisma.dmAiSettings.findUnique({ where: { dmAccountId: account.id } })) as unknown as Record<string, unknown> | null);
  await prisma.dmAiDraft.updateMany({
    where: { threadId: thread.id, status: "queued", createdAt: { lt: ev.at } },
    data: { status: "discarded", reason: "The owner replied from his phone", sendAt: null },
  });
  if (!s.pauseOnTeamReply) return;
  // 0 hours: until someone presses "Let the AI answer again", as when the team replies from the Inbox.
  const until = s.resumeAfterHours ? new Date(ev.at.getTime() + s.resumeAfterHours * 3600_000) : new Date(Date.UTC(9999, 0, 1));
  if (until.getTime() <= Date.now() || (thread.aiPausedUntil && thread.aiPausedUntil >= until)) return;
  await prisma.dmThread.update({ where: { id: thread.id }, data: { aiPausedUntil: until } });
}

/** One message into its contact, thread and row. The new inbound message, for the automations, or null. */
async function ingestMessage(account: DmAccount, ev: MessageEvent, token: string | null, conversationId?: string): Promise<InboundMessage | false | null> {
  let contact = await prisma.dmContact.findUnique({
    where: { dmAccountId_externalId: { dmAccountId: account.id, externalId: ev.contactId } },
  });
  if (!contact) {
    // Name and picture once, on first sight. A failed lookup leaves the IGSID showing, never the message lost.
    const profile = token ? await igProfile(token, ev.contactId) : { username: null, name: null, pic: null };
    contact = profile.username ? await adoptMirrored(account, ev.contactId, profile.username) : null;
    try {
      contact ??= await prisma.dmContact.create({
        data: {
          dmAccountId: account.id,
          externalId: ev.contactId,
          handle: profile.username,
          displayName: profile.name ?? profile.username,
          avatarUrl: profile.pic,
        },
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      contact = await prisma.dmContact.findUniqueOrThrow({
        where: { dmAccountId_externalId: { dmAccountId: account.id, externalId: ev.contactId } },
      });
    }
  }

  // A chat first mirrored through Zernio becomes a native chat when a native message lands on it.
  let thread = await prisma.dmThread.upsert({
    where: { dmAccountId_contactId: { dmAccountId: account.id, contactId: contact.id } },
    create: { dmAccountId: account.id, contactId: contact.id, source: "native", externalId: conversationId ?? null },
    update: { source: "native", ...(conversationId ? { externalId: conversationId } : {}) },
  });

  const known = await prisma.dmMessage.findUnique({
    where: { threadId_externalId: { threadId: thread.id, externalId: ev.mid } },
    select: { id: true },
  });
  if (known) return false;
  // Their first message ever here: no earlier inbound row (an echo of a private reply does not count).
  const firstMessage =
    ev.direction === "in" && !(await prisma.dmMessage.findFirst({ where: { threadId: thread.id, direction: "in" }, select: { id: true } }));
  let row: { id: string };
  try {
    row = await prisma.dmMessage.create({
      select: { id: true },
      data: {
        threadId: thread.id,
        externalId: ev.mid,
        direction: ev.direction,
        text: ev.text,
        attachments: ev.parts.length ? (ev.parts as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
        replyToExternalId: ev.replyTo,
        sentAt: ev.at,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) return false;
    throw e;
  }

  const inbound = ev.direction === "in";
  // Known before the chat's row is written, so nobody reads "we spoke last" off a bot's line in between.
  const writer = inbound ? null : await writerOf(account, thread.id, ev);
  // That took a moment, and a message of theirs may have come in: the row as it is now.
  if (writer) thread = (await prisma.dmThread.findUnique({ where: { id: thread.id } })) ?? thread;
  // By the second: Instagram's read gives whole seconds, and the row of a chat mirrored through Zernio holds
  // milliseconds. The same message read again from Instagram is the newest one, not one just before it.
  const second = (d: Date) => Math.floor(d.getTime() / 1000);
  const newest = !thread.lastMessageAt || second(ev.at) >= second(thread.lastMessageAt);
  const turn = writer ? writer.turn : "in";
  const missed = inbound && !newest && (!thread.lastInboundAt || ev.at > thread.lastInboundAt) && (await missedByAi(thread.id, ev.at));
  const lastInboundAt = inbound && (!thread.lastInboundAt || ev.at > thread.lastInboundAt) ? ev.at : thread.lastInboundAt;
  await prisma.dmThread.update({
    where: { id: thread.id },
    data: {
      ...(newest
        ? { lastMessageAt: thread.lastMessageAt && thread.lastMessageAt > ev.at ? thread.lastMessageAt : ev.at, lastPreview: previewOf(ev.text, ev.parts), ...(turn ? { lastDirection: turn } : {}) }
        : missed
          ? { lastDirection: "in" }
          : {}),
      ...(inbound ? { lastInboundAt, windowEndsAt: lastInboundAt ? new Date(lastInboundAt.getTime() + DM_WINDOW_MS) : null } : {}),
      ...(inbound && (!thread.readAt || ev.at > thread.readAt) ? { unread: { increment: 1 } } : {}),
      // A new message from them reopens a conversation someone marked done.
      ...(inbound && thread.status === "done" ? { status: "open" } : {}),
    },
  });
  if (inbound && (!contact.lastSeenAt || ev.at > contact.lastSeenAt)) {
    await prisma.dmContact.update({ where: { id: contact.id }, data: { lastSeenAt: ev.at } });
  }
  await publishDmEvent({ clientId: account.clientId, threadId: thread.id, messageId: row.id, kind: ev.direction });
  if (writer?.owner) await ownerReplied(account, thread, ev);
  return inbound
    ? { mid: ev.mid, contactId: ev.contactId, username: contact.handle, text: ev.text, parts: ev.parts, firstMessage, at: ev.at }
    : null;
}

/**
 * What the AI holds for a message they took back. A reply that was waiting
 * for it is dropped (nothing is said to a message that is gone), and the note
 * the AI wrote about it goes from its rows. The message before it gets its
 * turn back: a reply to it that was dropped only because they wrote again is
 * removed, so the next tick writes for it (the raw query in aiReplies.ts
 * picks a chat whose newest message that is still there has no row).
 */
// ponytail: a correction a person taught from a reply to that message stays (it is the team's own words), and so
// do the facts on the chat (they carry no source message, aiReplies.ts) and the short why of a turn that was
// skipped or handed off (core strips contact details from it; Needs you shows it). Link them to the message if
// that is not enough.
async function tookBack(threadId: string, mid: string): Promise<void> {
  const theirs = { threadId, OR: [{ forExternalId: mid }, { forExternalId: { startsWith: `${mid}#` } }] };
  await prisma.dmAiDraft.updateMany({ where: { ...theirs, status: { in: ["draft", "queued"] } }, data: { status: "discarded", reason: "They took the message back", sendAt: null } });
  await prisma.dmAiDraft.updateMany({ where: { ...theirs, note: { not: null } }, data: { note: null } });
  const newest = await prisma.dmMessage.findFirst({ where: { threadId, direction: "in", unsentAt: null }, orderBy: [{ sentAt: "desc" }, { id: "desc" }], select: { externalId: true } });
  if (!newest) return;
  const dropped = { threadId, status: "discarded", reason: WROTE_AGAIN };
  const like = await prisma.dmAiDraft.deleteMany({ where: { ...dropped, forExternalId: `${newest.externalId}#react` } });
  await prisma.dmAiDraft.deleteMany({ where: { ...dropped, forExternalId: newest.externalId } });
  // A like that was the whole answer has a turn that was skipped, not dropped: it goes with the like.
  if (like.count) await prisma.dmAiDraft.deleteMany({ where: { threadId, forExternalId: newest.externalId, status: "skipped" } });
}

/** A change to a message we already have. Unknown mids are ignored, as fewchat does. */
async function applyUpdate(account: DmAccount, ev: Exclude<IgEvent, MessageEvent>): Promise<void> {
  const row = await prisma.dmMessage.findFirst({
    where: { externalId: ev.mid, thread: { dmAccountId: account.id } },
    select: { id: true, threadId: true, reactions: true },
  });
  if (!row) return;
  const changed = () => publishDmEvent({ clientId: account.clientId, threadId: row.threadId, messageId: row.id, kind: ev.kind });
  if (ev.kind === "reaction") {
    const reactions = { ...((row.reactions as Record<string, string> | null) ?? {}) };
    if (ev.emoji) reactions[ev.who] = ev.emoji;
    else delete reactions[ev.who];
    await prisma.dmMessage.update({
      where: { id: row.id },
      data: { reactions: Object.keys(reactions).length ? reactions : Prisma.JsonNull },
    });
  } else if (ev.kind === "edit") {
    await prisma.dmMessage.update({ where: { id: row.id }, data: { text: ev.text, editedAt: new Date() } });
  } else {
    // They took it back: what it said and showed goes too (Meta Platform Terms).
    await prisma.dmMessage.update({
      where: { id: row.id },
      data: { text: null, attachments: Prisma.JsonNull, reactions: Prisma.JsonNull, transcript: null, unsentAt: new Date() },
    });
    await tookBack(row.threadId, ev.mid);
  }
  await changed();
}

/**
 * Events into the database. Accounts that are not connected natively are
 * skipped: Meta delivers for every account subscribed to the app, and an
 * account that disconnected has no business collecting new messages here.
 */
export async function ingest(
  events: IgEvent[],
  opts: { conversationId?: string } = {},
): Promise<{ added: number; inbound: Array<{ account: DmAccount; message: InboundMessage }> }> {
  let added = 0;
  const inbound: Array<{ account: DmAccount; message: InboundMessage }> = [];
  const accounts = new Map<string, DmAccount | null>();
  for (const ev of events) {
    if (!accounts.has(ev.accountId)) {
      accounts.set(
        ev.accountId,
        await prisma.dmAccount.findFirst({
          where: { platform: "instagram", externalId: ev.accountId, transport: "native" },
        }),
      );
    }
    const account = accounts.get(ev.accountId);
    if (!account) continue;
    if (ev.kind === "message") {
      const got = await ingestMessage(account, ev, tokenOf(account), opts.conversationId);
      if (got !== false) added++;
      if (got) inbound.push({ account, message: got });
    } else {
      await applyUpdate(account, ev);
    }
  }
  for (const account of accounts.values()) {
    if (account) await prisma.dmAccount.update({ where: { id: account.id }, data: { lastWebhookAt: new Date() } });
  }
  return { added, inbound };
}

/**
 * The queued half of POST /webhooks/meta: messages into threads, then the
 * automations (F4) for the new inbound messages and the comments. Only the
 * webhook runs automations: the missed-DM sync finds old messages, and
 * answering those late would be a surprise, not a reply.
 */
export async function processWebhookEvent(eventId: string): Promise<void> {
  const row = await prisma.dmWebhookEvent.findUnique({ where: { id: eventId } });
  if (!row || row.processedAt || !row.signatureOk) return;
  try {
    const { inbound } = await ingest(parseWebhook(row.payload));
    for (const { account, message } of inbound) await handleMessage(account, message);
    await runCommentAutomations(parseComments(row.payload));
    await prisma.dmWebhookEvent.update({ where: { id: eventId }, data: { processedAt: new Date(), error: null } });
  } catch (e) {
    await prisma.dmWebhookEvent.update({
      where: { id: eventId },
      data: { error: (e instanceof Error ? e.message : String(e)).slice(0, 500) },
    });
    throw e;
  }
}

const OVERLAP_MS = 2 * 60 * 1000;
const MAX_PAGES = 4;

/**
 * The webhook's safety net: Instagram has gone quiet for half an hour at a
 * time. Re-reads conversations updated since the last sync and records any
 * message not already here. The first run reads the most recent page, so a
 * newly connected account opens on its recent conversations, not an empty
 * inbox. Group chats are left out: Instagram only lets them be read.
 * A chat Instagram fails to give does not stop the others; the watermark then
 * stays where it was, so the next run reads it again.
 */
export async function syncAccount(account: DmAccount, now = new Date()): Promise<number> {
  const token = tokenOf(account);
  if (!token || !account.externalId) return 0;
  const me = account.externalId;
  const watermark = account.lastSyncAt?.getTime() ?? 0;
  let newest = watermark;
  let added = 0;
  let failed: unknown;
  let next: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await igConversations(token, next);
    let reachedOld = false;
    for (const c of res.data) {
      const updated = Date.parse(c.updated_time);
      if (watermark && updated < watermark - OVERLAP_MS) {
        reachedOld = true;
        break;
      }
      newest = Math.max(newest, updated);
      const others = (c.participants?.data ?? []).filter((p) => p.id !== me);
      if (others.length !== 1) continue;
      const other = others[0]!;
      try {
        const { events } = await igLastMessage(token, me, other.id);
        // Oldest first, as they were written: who sent a line is told by the one before it (otherBot).
        added += (await ingest([...events].reverse(), { conversationId: c.id })).added;
      } catch (e) {
        if (e instanceof InstagramError && e.tokenInvalid) throw e;
        failed ??= e;
      }
    }
    // First run: one page of recent history is the backfill; older is history.
    if (reachedOld || !res.next || !watermark) break;
    next = res.next;
  }
  if (failed) throw failed;
  await prisma.dmAccount.update({
    where: { id: account.id },
    data: { lastSyncAt: new Date(newest || now.getTime()), error: null },
  });
  return added;
}

/**
 * TikTok DMs (TT1): every brand's connected TikTok accounts read through
 * Zernio into the inbox mirror (packages/db zernioDm.ts, the same code the
 * Inbox's own poll runs), so new chats and each one's 48 hour window are
 * here for AI replies with no Inbox open. Zernio has no webhook to us, so this
 * pass is the push. Per brand, like the Messenger inbox: nothing crosses
 * brands. Returns the warnings, for the log.
 */
export async function syncZernioTikTok(z: ZernioDmReader | null): Promise<string[]> {
  if (!z) return [];
  const socials = await prisma.socialAccount.findMany({
    where: {
      platform: "tiktok",
      status: "connected",
      deletedAt: null,
      providerAccountId: { not: null },
      client: { deletedAt: null, providerProfileId: { not: null } },
    },
    select: { id: true, platform: true, handle: true, providerAccountId: true, dmAccount: true, client: { select: { id: true, providerProfileId: true } } },
    orderBy: { createdAt: "asc" },
  });
  const byClient = new Map<string, typeof socials>();
  for (const s of socials) byClient.set(s.client.id, [...(byClient.get(s.client.id) ?? []), s]);
  const warnings: string[] = [];
  for (const group of byClient.values()) {
    try {
      warnings.push(...(await pullZernioThreads(z, group[0]!.client, group)));
    } catch (e) {
      warnings.push(`TikTok DM sync failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return warnings;
}

/** A token Instagram refused: stop using it, say so where the operator looks. */
export async function markRevoked(account: DmAccount, why: string): Promise<void> {
  await prisma.dmAccount.update({ where: { id: account.id }, data: { status: "revoked", error: why } });
  const client = await prisma.client.findUnique({ where: { id: account.clientId }, select: { agencyId: true } });
  if (!client) return;
  const key = `dm_token_revoked:${account.id}`;
  await prisma.systemAlert.upsert({
    where: { agencyId_key: { agencyId: client.agencyId, key } },
    create: {
      agencyId: client.agencyId,
      key,
      kind: "dm_token",
      severity: "error",
      clientId: account.clientId,
      message: `Instagram stopped accepting replies for @${account.username ?? "this account"}. Reconnect it in Workflows, Inbox.`,
      detail: why.slice(0, 500),
    },
    update: { detail: why.slice(0, 500), lastSeenAt: new Date(), count: { increment: 1 }, dismissedAt: null },
  });
}

/**
 * Deliveries that were stored but never queued (the queue was down when the
 * webhook answered) or whose job gave up. Two days back is plenty: past that
 * the missed-DM sync has the messages anyway.
 */
export async function sweepWebhookEvents(now = new Date()): Promise<void> {
  const stale = await prisma.dmWebhookEvent.findMany({
    where: {
      signatureOk: true,
      processedAt: null,
      receivedAt: { lt: new Date(now.getTime() - 60_000), gt: new Date(now.getTime() - 2 * 24 * 3600_000) },
    },
    orderBy: { receivedAt: "asc" },
    take: 100,
    select: { id: true },
  });
  for (const e of stale) await processWebhookEvent(e.id).catch(() => undefined);
}

export async function syncAll(): Promise<void> {
  await sweepWebhookEvents();
  const accounts = await prisma.dmAccount.findMany({ where: { transport: "native", status: "active" } });
  for (const account of accounts) {
    try {
      const added = await syncAccount(account);
      if (added) console.log(`[dm] sync recorded ${added} missed message(s) for @${account.username ?? account.id}`);
    } catch (e) {
      if (e instanceof InstagramError && e.tokenInvalid) await markRevoked(account, e.message);
      else {
        console.error("[dm] sync failed", account.id, e instanceof Error ? e.message : e);
        await prisma.dmAccount.update({
          where: { id: account.id },
          data: { error: (e instanceof Error ? e.message : String(e)).slice(0, 500) },
        });
      }
    }
  }
}

/** Refresh when fewer than this many days are left. Daily runs leave a month of retries. */
const REFRESH_WITHIN_MS = 30 * 24 * 60 * 60 * 1000;

/** Keeps every 60-day token alive. Instagram only refreshes a token at least a day old. */
export async function refreshTokens(now = new Date()): Promise<void> {
  const due = await prisma.dmAccount.findMany({
    where: {
      transport: "native",
      status: "active",
      accessTokenEnc: { not: null },
      OR: [{ tokenExpiresAt: null }, { tokenExpiresAt: { lt: new Date(now.getTime() + REFRESH_WITHIN_MS) } }],
    },
  });
  for (const account of due) {
    const token = tokenOf(account);
    if (!token) continue;
    if (account.tokenRefreshedAt && now.getTime() - account.tokenRefreshedAt.getTime() < 24 * 3600_000) continue;
    try {
      const fresh = await igRefreshToken(token);
      await prisma.dmAccount.update({
        where: { id: account.id },
        data: { accessTokenEnc: encryptSecret(fresh.token), tokenExpiresAt: fresh.expiresAt, tokenRefreshedAt: now, error: null },
      });
    } catch (e) {
      if (e instanceof InstagramError && e.tokenInvalid) await markRevoked(account, e.message);
      else console.error("[dm] token refresh failed", account.id, e instanceof Error ? e.message : e);
    }
  }
}

/**
 * Deliveries are kept for a fortnight once processed, and refused ones (no
 * payload) for a week: enough to debug with, not a second copy of everyone's
 * messages.
 */
export async function pruneWebhookEvents(now = new Date()): Promise<void> {
  const day = 24 * 3600_000;
  await prisma.dmWebhookEvent.deleteMany({
    where: {
      OR: [
        { processedAt: { lt: new Date(now.getTime() - 14 * day) } },
        { signatureOk: false, receivedAt: { lt: new Date(now.getTime() - 7 * day) } },
      ],
    },
  });
}

onTokenRefused(markRevoked);

export type DmJob = { kind: "ingest"; eventId: string } | { kind: "sync" } | { kind: "refresh" };

export async function runDmJob(job: DmJob): Promise<void> {
  if (job.kind === "ingest") await processWebhookEvent(job.eventId);
  else if (job.kind === "sync") await syncAll();
  else if (job.kind === "refresh") {
    await refreshTokens();
    await pruneWebhookEvents();
    await pruneRuns();
  }
}
