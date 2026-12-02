import { Prisma, type DmAccount } from "@prisma/client";
import { TIKTOK_DM, tiktokCounts } from "@toreroflow/core";
import { publishDmEvent } from "./dmEvents";
import { getPrisma } from "./index";

/**
 * The Zernio inbox mirror, shared by the API (the Inbox's list poll) and the
 * worker (TT1: a timed pass so TikTok chats reach AI replies with no Inbox
 * open). Zernio threads are mirrored as the list row, contact, stage, tags
 * and notes; their messages stay at Zernio and are read live.
 *
 * TikTok threads also keep their reply window here (lastInboundAt,
 * windowEndsAt, lastDirection), read from the newest messages whenever the
 * thread moves: TikTok takes 10 replies within 48 hours of their last message.
 *
 * Every write is keyed (contact per account and participant, thread per
 * contact), so the API's poll and the worker's pass running at once, a
 * restart, or a second run over the same list never make a second row.
 */

/** What the mirror needs from Zernio. ZernioProvider has it. */
export interface ZernioDmReader {
  conversations(
    profileId: string,
    opts: { accountId?: string },
  ): Promise<
    Array<{
      id: string;
      participantId: string | null;
      participantName: string | null;
      participantPicture: string | null;
      lastMessage: string | null;
      updatedTime: string | null;
      unreadCount: number;
    }>
  >;
  threadPage(
    conversationId: string,
    accountId: string,
    opts?: { limit?: number },
  ): Promise<{ messages: Array<{ id: string; direction: "incoming" | "outgoing"; createdAt: string | null }> }>;
}

/** One social account to mirror, with its DM row when it has one. */
export interface ZernioDmTarget {
  id: string;
  platform: string;
  handle: string;
  providerAccountId: string | null;
  dmAccount: DmAccount | null;
}

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
/** Two syncs creating the same row at once: the loser's second try finds the winner's row. */
async function keyed<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (e) {
    if (!isUnique(e)) throw e;
    return write();
  }
}

/** Messages read for a TikTok window: 10 replies at most follow their last message. */
const TIKTOK_PAGE = 20;
/** ponytail: TikTok threads re-read per account per pass; the rest wait for the next pass. */
const TIKTOK_READS_PER_PASS = 25;

/** A TikTok thread's state from its newest messages: their last message, who wrote last, our replies since. */
export function tiktokThreadState(messages: Array<{ direction: "incoming" | "outgoing" | "in" | "out"; createdAt: string | null }>): {
  lastInboundAt: Date | null;
  outSince: number;
  lastDirection: "in" | "out" | null;
  newestAt: Date | null;
} {
  const rows = messages.map((m) => ({
    direction: (m.direction === "outgoing" || m.direction === "out" ? "out" : "in") as "in" | "out",
    at: m.createdAt ? new Date(m.createdAt) : null,
  }));
  const newest = [...rows].filter((m) => m.at).sort((a, b) => b.at!.getTime() - a.at!.getTime())[0] ?? null;
  return { ...tiktokCounts(rows), lastDirection: newest?.direction ?? null, newestAt: newest?.at ?? null };
}

/** The thread columns a TikTok state sets. A page with no message from them keeps what was known. */
export function tiktokThreadData(
  state: ReturnType<typeof tiktokThreadState>,
  had: { lastInboundAt: Date | null } | null,
): { lastInboundAt?: Date; windowEndsAt?: Date; lastDirection?: "in" | "out" } {
  const lastInboundAt = state.lastInboundAt ?? had?.lastInboundAt ?? null;
  return {
    ...(lastInboundAt ? { lastInboundAt, windowEndsAt: new Date(lastInboundAt.getTime() + TIKTOK_DM.windowMs) } : {}),
    ...(state.lastDirection ? { lastDirection: state.lastDirection } : {}),
  };
}

/**
 * Pull these accounts' Zernio threads into the mirror. Best effort per
 * account: one account Zernio cannot read must not blank the others, so
 * failures come back as warnings beside whatever the mirror already has.
 */
export async function pullZernioThreads(
  z: ZernioDmReader,
  client: { id: string; providerProfileId: string | null },
  targets: ZernioDmTarget[],
): Promise<string[]> {
  if (!client.providerProfileId) return [];
  const prisma = getPrisma();
  const warnings: string[] = [];
  for (const s of targets) {
    let conversations: Awaited<ReturnType<ZernioDmReader["conversations"]>>;
    try {
      conversations = await z.conversations(client.providerProfileId, { accountId: s.providerAccountId! });
    } catch (e) {
      warnings.push(`Zernio could not read @${s.handle}: ${e instanceof Error ? e.message : "request failed"}`);
      continue;
    }
    const account =
      s.dmAccount ??
      (await keyed(() =>
        prisma.dmAccount.upsert({
          where: { socialAccountId: s.id },
          create: { clientId: client.id, socialAccountId: s.id, platform: s.platform as DmAccount["platform"], transport: "zernio", username: s.handle },
          update: {},
        }),
      ));
    const tiktok = s.platform === "tiktok";
    let reads = 0;
    /** TikTok: the newest messages, for the window. Null when not read (not TikTok, the pass's budget, or Zernio failed). */
    const windowOf = async (conversationId: string) => {
      if (!tiktok || reads >= TIKTOK_READS_PER_PASS) return null;
      reads++;
      try {
        return tiktokThreadState((await z.threadPage(conversationId, s.providerAccountId!, { limit: TIKTOK_PAGE })).messages);
      } catch {
        return null;
      }
    };
    const ids = conversations.map((c) => c.id).filter(Boolean);
    const existing = new Map(
      (
        await prisma.dmThread.findMany({
          where: { dmAccountId: account.id, externalId: { in: ids } },
          include: { contact: true },
        })
      ).map((t) => [t.externalId!, t]),
    );
    for (const c of conversations) {
      if (!c.id) continue;
      const at = c.updatedTime ? new Date(c.updatedTime) : null;
      const have = existing.get(c.id);
      // Read here after their last message: Zernio still counts it unread, we do not.
      const unread = have?.readAt && at && have.readAt >= at ? 0 : c.unreadCount;
      const preview = c.lastMessage?.slice(0, 200) ?? null;
      // Zernio's list does not say who wrote last. Our own reply keeps its "out"
      // (same words), unread words are theirs, anything else is not guessed
      // (opening the thread fills it in from the messages; TikTok reads it here).
      const lastDirection = have && preview === have.lastPreview ? have.lastDirection : c.unreadCount > 0 ? "in" : null;
      if (have) {
        const moved = (at?.getTime() ?? 0) !== (have.lastMessageAt?.getTime() ?? 0);
        const win = moved || (tiktok && !have.lastInboundAt) ? await windowOf(c.id) : null;
        const tt = win ? tiktokThreadData(win, have) : {};
        const ttChanged =
          !!win && (tt.lastInboundAt?.getTime() !== have.lastInboundAt?.getTime() || (tt.lastDirection ?? have.lastDirection) !== have.lastDirection);
        if (moved || unread !== have.unread || preview !== have.lastPreview || ttChanged) {
          await prisma.dmThread.update({
            where: { id: have.id },
            data: {
              lastMessageAt: at,
              lastPreview: preview,
              lastDirection,
              unread,
              ...tt,
              ...(moved && have.status === "done" ? { status: "open" } : {}),
            },
          });
          // Zernio has no push to us: this poll is how a Zernio message reaches the other open Inboxes.
          await publishDmEvent({ clientId: client.id, threadId: have.id, kind: "thread" });
        }
        const seen = win?.lastInboundAt;
        if (
          c.participantPicture !== have.contact.avatarUrl ||
          (c.participantName && c.participantName !== have.contact.displayName) ||
          (seen && (!have.contact.lastSeenAt || seen > have.contact.lastSeenAt))
        ) {
          await prisma.dmContact.update({
            where: { id: have.contactId },
            data: {
              avatarUrl: c.participantPicture,
              displayName: c.participantName ?? have.contact.displayName,
              ...(seen && (!have.contact.lastSeenAt || seen > have.contact.lastSeenAt) ? { lastSeenAt: seen } : {}),
            },
          });
        }
        continue;
      }
      const win = await windowOf(c.id);
      const tt = win ? tiktokThreadData(win, null) : {};
      const externalId = c.participantId ?? `conv:${c.id}`;
      const contact = await keyed(() =>
        prisma.dmContact.upsert({
          where: { dmAccountId_externalId: { dmAccountId: account.id, externalId } },
          create: {
            dmAccountId: account.id,
            externalId,
            displayName: c.participantName,
            avatarUrl: c.participantPicture,
            ...(win?.lastInboundAt ? { lastSeenAt: win.lastInboundAt } : {}),
          },
          update: { displayName: c.participantName ?? undefined, avatarUrl: c.participantPicture },
        }),
      );
      const row = { lastMessageAt: at, lastPreview: preview, lastDirection, unread, ...tt };
      const created = await keyed(() =>
        prisma.dmThread.upsert({
          where: { dmAccountId_contactId: { dmAccountId: account.id, contactId: contact.id } },
          create: { dmAccountId: account.id, contactId: contact.id, source: "zernio", externalId: c.id, ...row },
          update: { externalId: c.id, ...row },
        }),
      );
      if (created?.id) await publishDmEvent({ clientId: client.id, threadId: created.id, kind: "thread" });
    }
  }
  return warnings;
}
