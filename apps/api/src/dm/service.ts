import type { FastifyRequest } from "fastify";
import { decryptSecret, getPrisma, pullZernioThreads, signedFilePath, type DmAccount, type Prisma } from "@toreroflow/db";
import {
  DM_AI_FOLLOW_MS,
  DM_AI_HANDOFF_CODES,
  DM_AI_NO_REPLY,
  DM_STAGES,
  dmAiFollowAt,
  dmPlatformOf,
  type DmAttachmentView,
  type DmContactView,
  type DmMessageView,
  type DmStage,
  type DmStatus,
  type DmThreadView,
} from "@toreroflow/core";
import { ZernioProvider, type InboxMessage } from "@toreroflow/publishers";
import { env, missingMetaConfig } from "../env";

/**
 * The unified inbox: native Instagram rows and Zernio read-through behind one
 * shape (DmThreadView / DmMessageView in packages/core/src/dm.ts).
 *
 * Which transport an account uses: native once it has been connected through
 * our Meta app, Zernio otherwise (Instagram before that connect, Facebook
 * Messenger always). Zernio threads are mirrored here only as the list row,
 * contact, stage, tags and notes; their messages stay at Zernio and are read
 * live, because a copy without a webhook behind it goes stale.
 */

export const nativeConfigured = (): boolean => missingMetaConfig().length === 0;

let zernioClient: ZernioProvider | null | undefined;
export function zernio(): ZernioProvider | null {
  if (zernioClient === undefined) {
    zernioClient =
      env.PUBLISH_PROVIDER === "zernio" && env.PUBLISH_PROVIDER_API_KEY
        ? new ZernioProvider(env.PUBLISH_PROVIDER_API_KEY)
        : null;
  }
  return zernioClient;
}
/** Tests swap the provider. */
export function setZernio(z: ZernioProvider | null): void {
  zernioClient = z;
}

export interface ClientRow {
  id: string;
  providerProfileId: string | null;
}

export async function ownedClient(clientId: string, agencyId: string): Promise<ClientRow | null> {
  return getPrisma().client.findFirst({
    where: { id: clientId, agencyId, deletedAt: null },
    select: { id: true, providerProfileId: true },
  });
}

/** The automations' platforms (F4): Instagram and Messenger. */
export const DM_PLATFORMS = ["instagram", "facebook"] as const;
/** The Inbox's, Contacts' and AI replies' (TT1): TikTok too, through Zernio, reply only. */
export const INBOX_PLATFORMS = [...DM_PLATFORMS, "tiktok"] as const;

/** The client's accounts on these platforms (Instagram and Facebook unless asked), each with its DM row if it has one. */
export async function dmSocialAccounts(clientId: string, platforms: readonly string[] = DM_PLATFORMS) {
  return getPrisma().socialAccount.findMany({
    where: { clientId, deletedAt: null, platform: { in: [...platforms] as Array<"instagram" | "facebook" | "tiktok"> } },
    select: {
      id: true,
      platform: true,
      handle: true,
      status: true,
      providerAccountId: true,
      dmAccount: true,
    },
    orderBy: { createdAt: "asc" },
  });
}
export type DmSocial = Awaited<ReturnType<typeof dmSocialAccounts>>[number];

export function transportOf(s: Pick<DmSocial, "dmAccount">): "native" | "zernio" {
  return s.dmAccount?.transport === "native" ? "native" : "zernio";
}

/** The account's Instagram Login token, or null when it cannot send. */
export function accountToken(account: Pick<DmAccount, "accessTokenEnc" | "status">): string | null {
  if (account.status !== "active" || !account.accessTokenEnc) return null;
  try {
    return decryptSecret(account.accessTokenEnc);
  } catch {
    return null;
  }
}

/**
 * Pull a Zernio account's threads into the mirror. Best effort per account:
 * one account Zernio cannot read must not blank the others, so failures come
 * back as warnings beside whatever the mirror already has.
 */
/**
 * The Inbox polls the list every 4 seconds while it is on screen (F3). Zernio
 * is asked at most once per ZERNIO_SYNC_MS per client and account set; polls in
 * between read the mirror and repeat the last warnings.
 * ponytail: per-process; a shared cache if the API ever runs as more than one process.
 */
const ZERNIO_SYNC_MS = 15_000;
const lastZernioSync = new Map<string, { at: number; warnings: string[] }>();
/** Checks reset it between cases. */
export const resetZernioSync = (): void => lastZernioSync.clear();

export async function syncZernioThreads(client: ClientRow, socials: DmSocial[]): Promise<string[]> {
  const z = zernio();
  const targets = socials.filter((s) => transportOf(s) === "zernio" && s.providerAccountId && s.status === "connected");
  if (!targets.length) return [];
  if (!z || !client.providerProfileId) return ["Zernio is not connected for this client, so its DMs cannot be read."];
  const key = `${client.id}:${targets.map((s) => s.id).sort().join(",")}`;
  const last = lastZernioSync.get(key);
  if (last && Date.now() - last.at < ZERNIO_SYNC_MS) return last.warnings;
  // The mirror itself is shared with the worker's TikTok pass (packages/db zernioDm.ts).
  const warnings = await pullZernioThreads(z, client, targets);
  lastZernioSync.set(key, { at: Date.now(), warnings });
  if (lastZernioSync.size > 2000) lastZernioSync.delete(lastZernioSync.keys().next().value!);
  return warnings;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export const threadInclude = {
  contact: { include: { tags: { include: { tag: { select: { name: true } } } } } },
  dmAccount: { select: { platform: true, transport: true, status: true, socialAccount: { select: { id: true, handle: true } } } },
} satisfies Prisma.DmThreadInclude;
type ThreadRow = Prisma.DmThreadGetPayload<{ include: typeof threadInclude }>;
type ContactRow = ThreadRow["contact"];

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const stageOf = (s: string): DmStage => ((DM_STAGES as readonly string[]).includes(s) ? (s as DmStage) : "new");

export function contactView(c: ContactRow): DmContactView {
  return {
    id: c.id,
    displayName: c.displayName,
    handle: c.handle,
    avatarUrl: c.avatarUrl,
    stage: stageOf(c.stage),
    tags: c.tags.map((t) => t.tag.name).sort(),
    notes: c.notes,
    optIn: c.optIn,
    lastSeenAt: iso(c.lastSeenAt),
  };
}

/** A handoff as the worker stores it ("<code>: <why>"), apart. An older row holds the why alone. */
export function handoffOf(stored: string | null): { code: string | null; why: string } {
  const [, code, why] = /^([a-z_]+)(?::\s*([\s\S]*))?$/.exec(stored ?? "") ?? [];
  return (DM_AI_HANDOFF_CODES as readonly string[]).includes(code ?? "") ? { code: code!, why: why ?? "" } : { code: null, why: stored ?? "" };
}

export function threadView(t: ThreadRow): DmThreadView {
  const native = t.source === "native";
  const tiktok = t.dmAccount.platform === "tiktok";
  return {
    id: t.id,
    source: native ? "native" : "zernio",
    platform: dmPlatformOf(t.dmAccount.platform),
    accountId: t.dmAccount.socialAccount.id,
    accountHandle: t.dmAccount.socialAccount.handle,
    status: (["open", "waiting", "done"].includes(t.status) ? t.status : "open") as DmStatus,
    unread: t.unread,
    pausedAt: iso(t.pausedAt),
    lastMessageAt: iso(t.lastMessageAt),
    lastPreview: t.lastPreview,
    lastDirection: t.lastDirection === "in" || t.lastDirection === "out" ? t.lastDirection : null,
    windowEndsAt: native || tiktok ? iso(t.windowEndsAt) : null,
    // A thread only exists once they wrote, so a reply is always into an existing conversation.
    canReply: native ? t.dmAccount.status === "active" && t.dmAccount.transport === "native" : !!t.externalId,
    contact: contactView(t.contact),
    // Why, in words: the code in front of it is for the text to the owner, not for a person to read.
    ai: { off: t.aiOff, handoffAt: iso(t.aiHandoffAt), handoffReason: handoffOf(t.aiHandoffReason).why || null, pausedUntil: iso(t.aiPausedUntil) },
    aiLabel: t.aiLabel ?? null,
  };
}

/** One AI row of a chat (a DmAiDraft), as Lead details reads it. */
export interface AiRow {
  kind: string;
  status: string;
  asked: boolean;
  sentHow: string | null;
  bubbles: string[];
  sendAt: Date | null;
  sentAt: Date | null;
  createdAt: Date;
}
type AiThread = Pick<
  ThreadRow,
  "aiLabel" | "aiLabelLocked" | "aiFacts" | "aiOff" | "aiHandoffAt" | "aiHandoffReason" | "aiAlertAt" | "aiPausedUntil" | "pausedAt" | "lastInboundAt" | "windowEndsAt"
>;

/**
 * Lead details (AI Responder): the chat's label and its lock, what the AI
 * learned, the follow-up timeline, and what the AI did here as lines for
 * between the bubbles. rows: the chat's AI rows, newest first.
 *
 * Follow-up rows are made one after the other, so a step with no row yet gets
 * the time it would go out (core dmAiFollowAt) with state "scheduled". A step
 * that will not go out ends the list: nothing is promised that the gates
 * would stop, and never more than the two a chat gets each time they go quiet. sending: the AI sends on its own in this chat at all (the
 * account is on autopilot, no kill switch, the chat is open and not a
 * friend's). The caller knows; without it no step is promised.
 */
export function threadAiInfo(t: AiThread, rows: AiRow[], sending: boolean, now = new Date()) {
  const sent = rows.filter((r) => r.status === "sent" && r.sentHow === "auto" && r.sentAt);
  // The follow-ups hang off the newest reply the AI sent, when it asked something and they have not written since.
  const ask = sent.find((r) => r.kind === "reply");
  const followUps: Array<{ step: number; at: string | null; state: "sent" | "scheduled" }> = [];
  if (ask?.asked && ask.sentAt && !(t.lastInboundAt && t.lastInboundAt > ask.sentAt)) {
    const stopped =
      !sending ||
      t.aiOff || !!t.pausedAt || !!t.aiHandoffAt || (!!t.aiPausedUntil && t.aiPausedUntil > now) || t.aiLabel === "quiet" || (DM_AI_NO_REPLY as readonly string[]).includes(t.aiLabel ?? "");
    // Two for each time they go quiet (the worker counts the same way): what went out before they last wrote does not count.
    let left = DM_AI_FOLLOW_MS.length - sent.filter((r) => r.kind.startsWith("follow") && (!t.lastInboundAt || r.sentAt! > t.lastInboundAt)).length;
    let prev = ask.sentAt;
    for (const step of [1, 2] as const) {
      const row = rows.find((r) => r.kind === `follow${step}` && r.createdAt >= ask.sentAt!);
      if (row?.status === "sent" && row.sentAt) {
        followUps.push({ step, at: iso(row.sentAt), state: "sent" });
        prev = row.sentAt;
        continue;
      }
      const at: Date | null = row ? (row.status === "queued" ? row.sendAt : null) : dmAiFollowAt(step, prev, t.windowEndsAt);
      if (stopped || !at || left-- <= 0) break;
      followUps.push({ step, at: iso(at), state: "scheduled" });
      prev = at;
    }
  }
  const { code: handoff, why: reason } = handoffOf(t.aiHandoffReason);
  const events = [
    ...sent
      .filter((r) => /^follow[12]$/.test(r.kind))
      // The time it was due: sentAt is stamped just after the message left, which would put the line under it, above the next one.
      .map((r) => ({ at: iso(r.sendAt ?? r.sentAt)!, text: `No reply for ${DM_AI_FOLLOW_MS[Number(r.kind.slice(-1)) - 1]! / 60_000} minutes. Follow-up ${r.kind.slice(-1)} of ${DM_AI_FOLLOW_MS.length}` })),
    ...(t.aiHandoffAt ? [{ at: iso(t.aiHandoffAt)!, text: `Handed to your team${reason ? `: ${reason}` : ""}` }] : []),
    ...(t.aiAlertAt ? [{ at: iso(t.aiAlertAt)!, text: "The owner got a text about this chat" }] : []),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return {
    label: t.aiLabel ?? null,
    locked: t.aiLabelLocked === true,
    facts: (t.aiFacts ?? null) as Record<string, string> | null,
    followUps,
    handoff: t.aiHandoffAt ? handoff : null,
    texted: iso(t.aiAlertAt),
    events,
  };
}

/** How far a message's own time may sit outside its row's: the messages go out one by one, on Meta's clock and on ours. */
const AI_ROW_SLACK_MS = 5 * 60_000;
/**
 * Whether a message of that time went out with this AI row: no sooner than
 * the row was written and no later than it was stamped sent. A time that is
 * not known holds, so the words alone decide.
 */
export const aiRowHolds = (r: Pick<AiRow, "createdAt" | "sentAt">, at: Date | string | null | undefined): boolean => {
  const t = at ? new Date(at).getTime() : NaN;
  return Number.isNaN(t) || !r.sentAt || (t >= r.createdAt.getTime() - AI_ROW_SLACK_MS && t <= r.sentAt.getTime() + AI_ROW_SLACK_MS);
};

/** The AI's own messages of a chat, by their words: the rows that sent each, newest first (its kind is the tag: "reply", "follow1", "handoff", "thanks"). */
// ponytail: matched by words and time, not by id: a row keeps the id of its first message only, and a message keeps no row id
// (the schema has no column for either). The owner sending the AI's exact words from the Instagram app in the same minutes still
// gets the tag, and a message older than the newest 200 rows loses it. Keep every message id on the row and match by id if that matters.
export const aiBubbleKinds = (rows: AiRow[]): Map<string, AiRow[]> => {
  const by = new Map<string, AiRow[]>();
  for (const r of rows) {
    if (r.status !== "sent" || r.sentHow !== "auto") continue;
    for (const b of r.bubbles) by.set(b.trim(), [...(by.get(b.trim()) ?? []), r]);
  }
  return by;
};

/**
 * The message with the AI tag, when the AI wrote it: an outgoing message no
 * person pressed Send on, whose words are a bubble of an AI row sent at that
 * time. The same words on another day are the owner's own.
 */
export const tagAi = (m: DmMessageView, kinds: Map<string, AiRow[]>, byPerson = false): DmMessageView => {
  const row = !byPerson && m.direction === "out" ? kinds.get((m.text ?? "").trim())?.find((r) => aiRowHolds(r, m.sentAt)) : undefined;
  return row ? { ...m, ai: row.kind } : m;
};

/**
 * The API's own public origin for this request, so media links are absolute
 * and work from the web app, the desktop app and an older desktop build that
 * draws whatever URL it is given.
 */
export function originOf(request: FastifyRequest): string {
  // Both public doors (Caddy and the Tailscale Funnel) are HTTPS only, and the
  // Funnel does not promise an X-Forwarded-Proto, so production is always https.
  const proto = env.IS_PRODUCTION
    ? "https"
    : String(request.headers["x-forwarded-proto"] ?? request.protocol).split(",")[0]!.trim();
  return `${proto}://${request.host}`;
}

/** A signed link to our media proxy. The signature is the whole permission. */
export function mediaLink(origin: string, key: string): string {
  return origin + signedFilePath(key, env.JWT_SECRET).replace(/^\/files\//, "/dm/media/");
}

/**
 * Original Zernio attachment URLs, remembered for an hour so a fresh image is
 * one hop. Past that, or after a restart, the proxy asks Zernio for a new
 * one (attachmentUrl), which is what makes old threads draw.
 * ponytail: per-process and capped at 5000; a shared cache if this ever runs
 * as more than one API process.
 */
const zernioHints = new Map<string, { url: string; at: number }>();
const HINT_TTL_MS = 60 * 60 * 1000;
export function rememberZernioUrl(key: string, url: string): void {
  zernioHints.delete(key);
  zernioHints.set(key, { url, at: Date.now() });
  if (zernioHints.size > 5000) zernioHints.delete(zernioHints.keys().next().value!);
}
export function zernioHint(key: string): string | null {
  const hit = zernioHints.get(key);
  return hit && Date.now() - hit.at < HINT_TTL_MS ? hit.url : null;
}

export const zernioMediaKey = (socialAccountId: string, conversationId: string, messageId: string, i: number) =>
  `z/${socialAccountId}/${conversationId}/${messageId}/${i}`;

/** Zernio attachments as proxy links; the original goes in the hint cache. */
export function zernioAttachments(
  origin: string,
  socialAccountId: string,
  conversationId: string,
  m: InboxMessage,
): DmAttachmentView[] {
  return m.attachments.map((a, i) => {
    const key = zernioMediaKey(socialAccountId, conversationId, m.id, i);
    if (a.url) rememberZernioUrl(key, a.url);
    // Linked even without a URL: the proxy can still ask Zernio for a fresh one.
    return { type: a.type ?? "file", url: mediaLink(origin, key) };
  });
}

export function zernioMessageView(origin: string, socialAccountId: string, conversationId: string, m: InboxMessage): DmMessageView {
  return {
    id: m.id,
    externalId: m.id,
    direction: m.direction === "outgoing" ? "out" : "in",
    text: m.message || null,
    attachments: zernioAttachments(origin, socialAccountId, conversationId, m),
    replyTo: null,
    reactions: null,
    unsent: false,
    edited: false,
    transcript: null,
    status: "sent",
    error: null,
    sentAt: m.createdAt,
  };
}

/**
 * A Zernio thread's message count. Zernio has none, so the thread is walked
 * once and the count kept with its newest message; later reads add only what
 * came after that message (no walk at all while nothing new arrived).
 * ponytail: per-process and capped like zernioHints; deletions are not taken off.
 */
const zernioCounts = new Map<string, { newest: string | null; count: number; exact: boolean }>();
export async function zernioCount(
  z: ZernioProvider,
  conversationId: string,
  accountId: string,
  /** The newest message on the page just read, or null for an older page. */
  newest: string | null,
): Promise<{ count: number; exact: boolean }> {
  const key = `${accountId}:${conversationId}`;
  const hit = zernioCounts.get(key);
  if (hit && (newest === null || hit.newest === newest)) return hit;
  const walked = await z.countMessages(conversationId, accountId, hit?.newest ?? undefined);
  const out = walked.stopped && hit ? { count: hit.count + walked.count, exact: hit.exact } : { count: walked.count, exact: walked.exact };
  zernioCounts.delete(key);
  zernioCounts.set(key, { newest: newest ?? hit?.newest ?? null, ...out });
  if (zernioCounts.size > 5000) zernioCounts.delete(zernioCounts.keys().next().value!);
  return out;
}
/** Checks reset it between cases. */
export const resetZernioCounts = (): void => zernioCounts.clear();

/**
 * Messages stored here that a Zernio page does not show (yet): an account
 * that moved to Torerone's Meta app keeps its old Zernio threads, and the
 * webhook writes their new messages here, often before Zernio has them.
 * Same Instagram message id, or the same words the same way within 10
 * seconds, is the same message.
 */
export function notInZernio(page: DmMessageView[], stored: DmMessageView[]): DmMessageView[] {
  const ids = new Set(page.map((m) => m.externalId));
  const t = (m: DmMessageView) => Date.parse(m.sentAt ?? "");
  const same = (a: DmMessageView, b: DmMessageView) =>
    a.direction === b.direction && (a.text ?? "") === (b.text ?? "") && Math.abs(t(a) - t(b)) <= 10_000;
  return stored.filter((s) => !ids.has(s.externalId) && !page.some((m) => same(m, s)));
}

/** Oldest first; equal or unknown times keep their order. */
export function byTime(ms: DmMessageView[]): DmMessageView[] {
  const t = (m: DmMessageView) => Date.parse(m.sentAt ?? "") || 0;
  return ms.map((m, i) => [m, i] as const).sort((a, b) => t(a[0]) - t(b[0]) || a[1] - b[1]).map(([m]) => m);
}

type MessageRow = Prisma.DmMessageGetPayload<object>;
type StoredPart = { type?: string; url?: string | null; preview?: string | null; title?: string | null; link?: string | null };

export function nativeMessageView(origin: string, m: MessageRow): DmMessageView {
  const parts = Array.isArray(m.attachments) ? (m.attachments as StoredPart[]) : [];
  return {
    id: m.id,
    externalId: m.externalId,
    direction: m.direction === "out" ? "out" : "in",
    text: m.text,
    attachments: parts.map((p, i) => ({
      type: p.type ?? "file",
      url: p.url ? mediaLink(origin, `n/${m.id}/${i}`) : null,
      title: p.title ?? null,
      // instagram.com permalinks are pages, not media: passed as links, never proxied.
      link: p.link ?? null,
    })),
    replyTo: m.replyToExternalId,
    reactions: (m.reactions as Record<string, string> | null) ?? null,
    unsent: !!m.unsentAt,
    edited: !!m.editedAt,
    transcript: m.transcript,
    status: m.status === "failed" ? "failed" : "sent",
    error: m.error,
    sentAt: iso(m.sentAt),
  };
}

/** Replace a contact's tags with exactly this set, creating the client's tags on first use. */
export async function setContactTags(clientId: string, contactId: string, names: string[]): Promise<void> {
  const prisma = getPrisma();
  const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  const tags = await Promise.all(
    wanted.map((name) =>
      prisma.dmTag.upsert({ where: { clientId_name: { clientId, name } }, create: { clientId, name }, update: {} }),
    ),
  );
  await prisma.dmContactTag.deleteMany({ where: { contactId, tagId: { notIn: tags.map((t) => t.id) } } });
  if (tags.length) {
    await prisma.dmContactTag.createMany({ data: tags.map((t) => ({ contactId, tagId: t.id })), skipDuplicates: true });
  }
}
