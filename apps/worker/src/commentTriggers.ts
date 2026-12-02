import { decryptSecret, formLinkFor, getPrisma, linkedVideoFor, Prisma, type DmAutomation } from "@toreroflow/db";
import {
  configOf,
  deliveryOf,
  fillFormLink,
  fillText,
  fillVideo,
  isOwnBrand,
  linkAllows,
  NEW_TRIGGER_PLATFORMS,
  pickAutomation,
  pickVariant,
  type DmAutomationConfig,
} from "@toreroflow/core";
import { accessTokenFrom, ytCommentReply, type PostComment, type ZernioProvider } from "@toreroflow/publishers";
import { env } from "./env";

/**
 * Keyword triggers on X, TikTok and YouTube (J1), run here rather
 * than as Zernio comment automations: Zernio refuses X ones, and its default
 * repeatPolicy "once" gives a person one reply per automation, while Tyrone
 * wants every matching comment answered. So the worker reads each account's
 * comments through Zernio's inbox (GET /v1/inbox/comments/{postId}), matches
 * the keyword and answers:
 *  - X: a DM in an existing Zernio conversation (Zernio documents no way to
 *    open one), else the public reply when the rule allows it, reason recorded.
 *  - TikTok, YouTube: a public reply under the comment (POST
 *    /v1/inbox/comments/{postId}). YouTube falls back to comments.insert through the channel's own Google
 *    connection (youtube.force-ssl) when Zernio cannot post it.
 *
 * Exactly once per comment: every comment is claimed by a DmAutomationRun row
 * unique per account and comment id (eventKey comment:<id>) before anything is
 * sent, so overlapping polls and restarts never answer twice. Comments older
 * than the rule going live are left alone; a video bound later is read from
 * the moment it binds. Torerone only: any other brand is skipped before
 * anything is read. DM_AUTOMATIONS_DRY_RUN=1 records what would go out.
 *
 * TikTok comment-to-message (a private DM to a high-intent commenter) needs an
 * approved TikTok Business Messaging app; its docs could not be read and no
 * credentials exist, so TIKTOK_COMMENT_TO_MESSAGE stays off and nothing calls
 * it (see tiktokDmPath). The public reply is what runs.
 */

export type CommentZernio = Pick<ZernioProvider, "commentedPosts" | "postComments" | "replyToComment" | "conversations" | "sendMessage">;

const prisma = getPrisma();
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const zernioName = (p: string) => (p === "x" ? "twitter" : p);
export const NO_X_CHAT = "No chat with this person yet, and X does not let the app start one";

/**
 * The switch for TikTok's native comment-to-message DM. Off: returns why, and
 * the rule posts its public reply. Turning it on needs the approved Business
 * Messaging app and a verified integration first; until then it says so.
 */
export function tiktokDmPath(flag = process.env.TIKTOK_COMMENT_TO_MESSAGE === "1"): { on: false; why: string } {
  return {
    on: false,
    why: flag
      ? "TIKTOK_COMMENT_TO_MESSAGE is set, but the TikTok Business Messaging integration is not built yet (needs the approved app and its docs). Posting the public reply."
      : "TikTok comment-to-message is off",
  };
}

type Rule = DmAutomation & { config: DmAutomationConfig; client: { name: string; providerProfileId: string | null }; socialAccount: { providerAccountId: string | null; handle: string } };

/** One pass over every live X, TikTok and YouTube rule. */
export async function pollCommentTriggers(zernio: CommentZernio | null, now = new Date()): Promise<{ accounts: number; comments: number; answered: number }> {
  const out = { accounts: 0, comments: 0, answered: 0 };
  if (!zernio) return out;
  const rows = await prisma.dmAutomation.findMany({
    where: { platform: { in: [...NEW_TRIGGER_PLATFORMS] }, status: "live", deletedAt: null, published: { not: Prisma.DbNull } },
    include: { client: { select: { name: true, providerProfileId: true } }, socialAccount: { select: { providerAccountId: true, handle: true } } },
    orderBy: { createdAt: "asc" },
  });
  const byAccount = new Map<string, Rule[]>();
  for (const r of rows) {
    if (!isOwnBrand(r.client.name)) continue; // Torerone only, before anything is read.
    byAccount.set(r.socialAccountId, [...(byAccount.get(r.socialAccountId) ?? []), { ...r, config: configOf((r.published ?? {}) as Record<string, unknown>) }]);
  }
  for (const [socialAccountId, rules] of byAccount) {
    const first = rules[0]!;
    const platform = first.platform;
    const profileId = first.client.providerProfileId;
    const accountId = first.socialAccount.providerAccountId;
    if (!profileId || !accountId) continue;
    const account = await prisma.dmAccount.upsert({
      where: { socialAccountId },
      create: { clientId: first.clientId, socialAccountId, platform: platform as "x", transport: "zernio", username: first.socialAccount.handle },
      update: {},
    });
    if (account.automationsPausedAt) continue;
    out.accounts++;
    // Each bound rule's own post, plus the recent posts when a rule answers every post.
    const posts = new Set(rules.filter((r) => r.bindStatus === "bound" && r.boundPostId).map((r) => r.boundPostId!));
    if (rules.some((r) => !r.bindStatus)) {
      try {
        for (const p of await zernio.commentedPosts(profileId, { platform: zernioName(platform), limit: 20 })) if (p.accountId === accountId) posts.add(p.id);
      } catch (e) {
        console.error(`[comment-triggers] could not list ${platform} posts for @${first.socialAccount.handle}: ${msg(e)}`);
      }
    }
    let chats: Map<string, string> | null = null;
    const chatWith = async (who: string | null): Promise<string | null> => {
      if (!who || platform !== "x") return null;
      if (!chats) {
        chats = new Map();
        try {
          for (const c of await zernio.conversations(profileId, { accountId, platform: "twitter", limit: 100 })) if (c.participantId) chats.set(c.participantId, c.id);
        } catch (e) {
          console.error(`[comment-triggers] could not read X chats: ${msg(e)}`);
        }
      }
      return chats.get(who) ?? null;
    };
    for (const postId of posts) {
      let comments: PostComment[];
      try {
        comments = await zernio.postComments(postId, accountId, 50);
      } catch (e) {
        console.error(`[comment-triggers] could not read comments on ${platform} ${postId}: ${msg(e)}`);
        continue;
      }
      for (const c of comments) {
        if (c.isOwner) continue;
        out.comments++;
        const r = await handleComment(zernio, { platform, accountId, dmAccountId: account.id, socialAccountId }, rules, postId, c, chatWith, now);
        if (r === "sent" || r === "replied" || r === "dry_run") out.answered++;
      }
    }
  }
  return out;
}

/** The YouTube fallback: comments.insert through the channel's own Google connection, when it has youtube.force-ssl. */
async function youtubeNativeReply(socialAccountId: string, parentId: string, text: string): Promise<void> {
  const conn = await prisma.platformConnection.findUnique({ where: { socialAccountId } });
  if (!conn || conn.status !== "active" || !conn.scopes.some((s) => s.endsWith("/youtube.force-ssl"))) throw new Error("no Google connection with youtube.force-ssl for this channel");
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new Error("Google OAuth is not configured on this server");
  const token = await accessTokenFrom({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }, decryptSecret(conn.refreshTokenEnc));
  await ytCommentReply(token, parentId, text);
}

/** One comment: matched, claimed (exactly once), answered. Returns the run's status. */
export async function handleComment(
  zernio: CommentZernio,
  acct: { platform: string; accountId: string; dmAccountId: string; socialAccountId: string },
  rules: Rule[],
  postId: string,
  c: PostComment,
  chatWith: (who: string | null) => Promise<string | null>,
  now = new Date(),
): Promise<string> {
  const at = c.createdTime ? new Date(c.createdTime) : now;
  const eligible = rules.filter((r) => linkAllows(r, postId) && at >= (r.publishedAt ?? r.createdAt));
  if (!eligible.length) return "old";
  const pick = pickAutomation(eligible, { kind: "comment", text: c.message, mediaId: postId, at });
  const who = c.authorId ?? (c.username ? `@${c.username}` : `comment:${c.id}`);
  let run;
  try {
    run = await prisma.dmAutomationRun.create({
      data: {
        dmAccountId: acct.dmAccountId,
        automationId: pick?.automation.id ?? null,
        eventKey: `comment:${c.id}`,
        trigger: "comment",
        contactExternalId: who,
        username: c.username,
        text: c.message.slice(0, 1000),
        mediaId: postId,
        commentId: c.id,
        status: pick ? "queued" : "ignored",
        reason: pick ? null : "No keyword matched",
        eventAt: at,
      },
    });
  } catch (e) {
    if (isUnique(e)) return "duplicate"; // Already handled, by an earlier poll or before a restart.
    throw e;
  }
  if (!pick) return "ignored";
  const a = pick.automation;
  const cfg = a.config;
  const finish = (data: Prisma.DmAutomationRunUpdateInput) => prisma.dmAutomationRun.update({ where: { id: run.id }, data });
  if (cfg.oncePerContact) {
    const before = await prisma.dmAutomationRun.findFirst({
      where: { automationId: a.id, contactExternalId: who, status: { in: ["sent", "replied", "dry_run"] }, test: false, id: { not: run.id } },
      select: { id: true },
    });
    if (before) {
      await finish({ status: "repeat", reason: "Already answered this person" });
      return "repeat";
    }
  }
  const video = await linkedVideoFor(prisma, a);
  const formLink = await formLinkFor(prisma, a, pick.keyword || cfg.keywords[0] || null);
  const fill = (t: string) => fillFormLink(fillVideo(fillText(t, { name: c.name, username: c.username }), video), formLink, cfg.appendFormLink);
  const first = fill(cfg.steps[0]?.text ?? "");
  const variant = pickVariant(cfg.publicReplies);
  const pub = variant ? fill(variant) : null;
  const count = (field: "sentCount" | "failedCount") =>
    prisma.dmAutomation.update({ where: { id: a.id }, data: { runCount: { increment: 1 }, [field]: { increment: 1 }, lastRunAt: now } });
  const reply = (text: string) =>
    zernio.replyToComment(postId, { accountId: acct.accountId, message: text, commentId: c.id });

  // TikTok, YouTube: the public reply is the answer.
  if (deliveryOf(acct.platform) === "reply") {
    const note = acct.platform === "tiktok" && process.env.TIKTOK_COMMENT_TO_MESSAGE === "1" ? tiktokDmPath().why : null;
    if (env.DM_AUTOMATIONS_DRY_RUN) {
      await finish({ status: "dry_run", reason: `Dry run: would reply "${first.slice(0, 120)}"` });
      return "dry_run";
    }
    try {
      await reply(first);
      await finish({ status: "replied", reason: note, sentAt: now, publicReplyAt: now, attempts: { increment: 1 } });
    } catch (e) {
      if (acct.platform !== "youtube") {
        await finish({ status: "failed", reason: `The reply failed: ${msg(e)}`, attempts: { increment: 1 } });
        await count("failedCount");
        return "failed";
      }
      try {
        await youtubeNativeReply(acct.socialAccountId, c.id, first);
        await finish({ status: "replied", reason: `Replied through YouTube directly: Zernio said ${msg(e)}`.slice(0, 500), sentAt: now, publicReplyAt: now, attempts: { increment: 1 } });
      } catch (e2) {
        await finish({ status: "failed", reason: `The reply failed: ${msg(e)}; YouTube directly: ${msg(e2)}`.slice(0, 500), attempts: { increment: 1 } });
        await count("failedCount");
        return "failed";
      }
    }
    await count("sentCount");
    return "replied";
  }

  // X: the DM in an existing chat, else the public reply when allowed.
  const chat = await chatWith(c.authorId);
  if (env.DM_AUTOMATIONS_DRY_RUN) {
    const what = chat ? `a DM: "${first.slice(0, 120)}"` : cfg.replyIfDmFails ? `a public reply: "${(pub ?? first).slice(0, 120)}"` : "nothing (no chat)";
    await finish({ status: "dry_run", reason: `Dry run: would send ${what}` });
    return "dry_run";
  }
  let dmError: string | null = chat ? null : NO_X_CHAT;
  if (chat) {
    try {
      await zernio.sendMessage(chat, { accountId: acct.accountId, message: first });
    } catch (e) {
      dmError = msg(e);
    }
  }
  if (!dmError) {
    await finish({ status: "sent", sentAt: now, attempts: { increment: 1 } });
    await count("sentCount");
    if (cfg.publicReplyOn && pub) {
      try {
        await reply(pub);
        await finish({ publicReplyAt: new Date() });
      } catch (e) {
        await finish({ reason: `DM sent; the public reply failed: ${msg(e)}` });
      }
    }
    return "sent";
  }
  if (cfg.replyIfDmFails) {
    try {
      await reply(pub ?? first);
      await finish({ status: "replied", reason: `Public reply instead: ${dmError}`, sentAt: now, publicReplyAt: now, attempts: { increment: 1 } });
      await count("sentCount");
      return "replied";
    } catch (e) {
      dmError = `${dmError}; the public reply failed too: ${msg(e)}`;
    }
  }
  await finish({ status: "failed", reason: dmError.slice(0, 500), attempts: { increment: 1 } });
  await count("failedCount");
  return "failed";
}
