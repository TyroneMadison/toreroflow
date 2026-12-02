import { decryptSecret, formLinkFor, getPrisma, landingSlugFor, linkedVideoFor, markQuotaSpent, Prisma, recordYouTubeUnits, youtubeQuota, type DmAutomation } from "@toreroflow/db";
import {
  afterOutcome,
  classifyFailure,
  configOf,
  deliveryOf,
  FAIL_INFO,
  fillFormLink,
  fillKeywordSlug,
  fillText,
  fillVideo,
  HELD_REASON,
  hourlyNextSlot,
  isOwnBrand,
  isOwnOrApp,
  keywordHit,
  linkAllows,
  NEW_TRIGGER_PLATFORMS,
  ownText,
  pausedReasonText,
  pickAutomation,
  pickDelaySec,
  pickRotating,
  replyPool,
  YT_CHECK_UNITS,
  YT_REPLY_UNITS,
  type DmAutomationConfig,
  type FailKind,
} from "@toreroflow/core";
import { accessTokenFrom, ytCommentReply, ytCommentStatus, type PostComment, type ZernioProvider } from "@toreroflow/publishers";
import { env } from "./env";

/**
 * Keyword triggers on X, TikTok and YouTube (J1), run here rather
 * than as Zernio comment automations: Zernio refuses X ones, and its default
 * repeatPolicy "once" gives a person one reply per automation. So the worker
 * reads each account's comments through Zernio's inbox (GET
 * /v1/inbox/comments/{postId}), matches the keyword and answers:
 *  - X: a DM in an existing Zernio conversation (Zernio documents no way to
 *    open one), else the public reply when the rule allows it, reason recorded.
 *  - TikTok, YouTube: a public reply under the comment (POST
 *    /v1/inbox/comments/{postId}). YouTube falls back to comments.insert through the channel's own Google
 *    connection (youtube.force-ssl) when Zernio cannot post it.
 *
 * Reply safety (L1): a matching comment is claimed and QUEUED, never answered
 * on the spot. drainCommentReplies sends it after the rule's random delay,
 * within the channel's per-hour cap and, on YouTube, the project's daily quota
 * (queued until midnight Pacific when it would go over). Public replies rotate
 * through the rule's variants, never the one used last on the same video. One
 * reply per commenter per video; the channel's own comments and the app's own
 * replies are never answered. Failures are classified, and a rule pauses
 * itself after too many in a row. A YouTube reply with a link is looked at
 * again a few minutes later: held for review means Needs approval.
 *
 * Exactly once per comment: every comment is claimed by a DmAutomationRun row
 * unique per account and comment id (eventKey comment:<id>) before anything is
 * sent, so overlapping polls and restarts never answer twice. Comments older
 * than the rule going live are left alone; a video bound later is read from
 * the moment it binds. Torerone only: any other brand is skipped before
 * anything is read or sent. DM_AUTOMATIONS_DRY_RUN=1 records what would go out.
 *
 * TikTok comment-to-message (a private DM to a high-intent commenter) needs an
 * approved TikTok Business Messaging app; its docs could not be read and no
 * credentials exist, so TIKTOK_COMMENT_TO_MESSAGE stays off and nothing calls
 * it (see tiktokDmPath). The public reply is what runs.
 */

export type CommentZernio = Pick<ZernioProvider, "commentedPosts" | "postComments" | "replyToComment" | "conversations" | "sendMessage">;

const prisma = getPrisma();
const HOUR = 3600_000;
const LEASE_MS = 5 * 60_000;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const zernioName = (p: string) => (p === "x" ? "twitter" : p);
export const NO_X_CHAT = "No chat with this person yet, and X does not let the app start one";
/** Statuses where a reply went out (or would have, in a dry run). */
const ANSWERED = ["replied", "sent", "needs_approval", "dry_run"];
const hasLink = (t: string) => /https?:\/\//i.test(t);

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

/** One pass over every live X, TikTok and YouTube rule: new matching comments are queued. */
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
    // Loop prevention: what the app itself posted on this channel lately (reply ids and words).
    const mine = await prisma.dmAutomationRun.findMany({
      where: { dmAccountId: account.id, status: { in: ANSWERED }, sentAt: { gte: new Date(now.getTime() - 30 * 24 * HOUR) } },
      select: { messageId: true, replyText: true },
      take: 1000,
    });
    const own = {
      replyIds: new Set(mine.map((m) => m.messageId).filter((x): x is string => !!x)),
      texts: new Set(mine.map((m) => (m.replyText ? ownText(m.replyText) : "")).filter(Boolean)),
      authorIds: new Set<string>(),
    };
    // Each bound rule's own post, plus the recent posts when a rule answers every post.
    const posts = new Set(rules.filter((r) => r.bindStatus === "bound" && r.boundPostId).map((r) => r.boundPostId!));
    if (rules.some((r) => !r.bindStatus)) {
      try {
        for (const p of await zernio.commentedPosts(profileId, { platform: zernioName(platform), limit: 20 })) if (p.accountId === accountId) posts.add(p.id);
      } catch (e) {
        console.error(`[comment-triggers] could not list ${platform} posts for @${first.socialAccount.handle}: ${msg(e)}`);
      }
    }
    for (const postId of posts) {
      let comments: PostComment[];
      try {
        comments = await zernio.postComments(postId, accountId, 50);
      } catch (e) {
        console.error(`[comment-triggers] could not read comments on ${platform} ${postId}: ${msg(e)}`);
        continue;
      }
      for (const c of comments) {
        if (isOwnOrApp(c, own)) continue; // Never the channel itself, never the app's own replies.
        out.comments++;
        const r = await handleComment({ platform, accountId, dmAccountId: account.id, socialAccountId }, rules, postId, c, now);
        if (r === "queued") out.answered++;
      }
    }
  }
  return out;
}

/**
 * One comment: matched and claimed (exactly once), then queued to go out after
 * the rule's random delay. Returns the run's status.
 */
export async function handleComment(
  acct: { platform: string; accountId: string; dmAccountId: string; socialAccountId: string },
  rules: Rule[],
  postId: string,
  c: PostComment,
  now = new Date(),
): Promise<string> {
  const at = c.createdTime ? new Date(c.createdTime) : now;
  const eligible = rules.filter((r) => linkAllows(r, postId) && at >= (r.publishedAt ?? r.createdAt));
  if (!eligible.length) return "old";
  const pick = pickAutomation(eligible, { kind: "comment", text: c.message, mediaId: postId, at });
  const who = c.authorId ?? (c.username ? `@${c.username}` : `comment:${c.id}`);
  const delay = pick ? pickDelaySec(pick.automation.replyDelayMinSec ?? 20, pick.automation.replyDelayMaxSec ?? 90) : 0;
  let run;
  try {
    run = await prisma.dmAutomationRun.create({
      data: {
        dmAccountId: acct.dmAccountId,
        automationId: pick?.automation.id ?? null,
        eventKey: `comment:${c.id}`,
        trigger: "comment",
        contactExternalId: who,
        username: c.username ?? c.name,
        text: c.message.slice(0, 1000),
        mediaId: postId,
        commentId: c.id,
        status: pick ? "queued" : "ignored",
        reason: pick ? `Waits ${delay} s before replying` : "No keyword matched",
        retryAt: pick ? new Date(now.getTime() + delay * 1000) : null,
        eventAt: at,
      },
    });
  } catch (e) {
    if (isUnique(e)) return "duplicate"; // Already handled, by an earlier poll or before a restart.
    throw e;
  }
  if (!pick) return "ignored";
  const a = pick.automation;
  const finish = (data: Prisma.DmAutomationRunUpdateInput) => prisma.dmAutomationRun.update({ where: { id: run.id }, data });
  // One reply per commenter per video (L1), whichever rule.
  const before = await prisma.dmAutomationRun.findFirst({
    where: { dmAccountId: acct.dmAccountId, contactExternalId: who, mediaId: postId, status: { in: ["queued", ...ANSWERED] }, test: false, id: { not: run.id } },
    select: { id: true },
  });
  if (before) {
    await finish({ status: "repeat", reason: "Already answered this person on this video", retryAt: null });
    return "repeat";
  }
  if (a.config.oncePerContact) {
    const once = await prisma.dmAutomationRun.findFirst({
      where: { automationId: a.id, contactExternalId: who, status: { in: ["queued", ...ANSWERED] }, test: false, id: { not: run.id } },
      select: { id: true },
    });
    if (once) {
      await finish({ status: "repeat", reason: "Already answered this person", retryAt: null });
      return "repeat";
    }
  }
  return "queued";
}

/** The YouTube fallback: comments.insert through the channel's own Google connection, when it has youtube.force-ssl. */
async function googleToken(socialAccountId: string): Promise<string | null> {
  const conn = await prisma.platformConnection.findUnique({ where: { socialAccountId } });
  if (!conn || conn.status !== "active" || !conn.scopes.some((s) => s.endsWith("/youtube.force-ssl"))) return null;
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
  return accessTokenFrom({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }, decryptSecret(conn.refreshTokenEnc));
}
async function youtubeNativeReply(socialAccountId: string, parentId: string, text: string): Promise<{ id: string | null }> {
  const token = await googleToken(socialAccountId);
  if (!token) throw new Error("no Google connection with youtube.force-ssl for this channel");
  return ytCommentReply(token, parentId, text);
}

type DueRun = Prisma.DmAutomationRunGetPayload<{
  include: { dmAccount: true; automation: { include: { client: { select: { name: true; providerProfileId: true } }; socialAccount: { select: { providerAccountId: true } } } } };
}>;

const QUOTA_WAIT = "Queued: today's YouTube quota is used up. It goes out after midnight Pacific, when YouTube resets it.";
const RATE_WAIT = "Queued: the platform asked to slow down. Trying again in a few minutes.";

/**
 * Sends the queued replies that are due (L1), oldest first: the channel's
 * per-hour cap and YouTube's daily quota first (over either: it waits, with
 * the reason), then the reply itself. Then the held-for-review checks.
 */
export async function drainCommentReplies(zernio: CommentZernio | null, now = new Date()): Promise<{ sent: number; waiting: number; failed: number; checked: number }> {
  const out = { sent: 0, waiting: 0, failed: 0, checked: 0 };
  if (!zernio) return out;
  const due: DueRun[] = await prisma.dmAutomationRun.findMany({
    where: { status: "queued", test: false, retryAt: { lte: now }, dmAccount: { platform: { in: [...NEW_TRIGGER_PLATFORMS] } } },
    orderBy: { retryAt: "asc" },
    take: 25,
    include: { dmAccount: true, automation: { include: { client: { select: { name: true, providerProfileId: true } }, socialAccount: { select: { providerAccountId: true } } } } },
  });
  // The variant each rule used last per video in this pass (every send in a pass shares `now`).
  const lastUsed = new Map<string, number>();
  // One copy of each rule for the whole pass, so a pause or a failure streak counts for the runs after it.
  const ruleOf = new Map<string, NonNullable<DueRun["automation"]>>();
  for (const run of due) {
    let a = run.automation;
    if (a) {
      const seen = ruleOf.get(a.id);
      if (seen) a = seen;
      else ruleOf.set(a.id, a);
    }
    if (!a || !isOwnBrand(a.client.name)) continue; // Torerone only: another brand's run is never touched.
    if (a.deletedAt || a.status !== "live") {
      await prisma.dmAutomationRun.update({ where: { id: run.id }, data: { status: "skipped", reason: a.autoPausedAt ? "Not sent: the rule paused itself after failed replies" : "Not sent: the rule was turned off", retryAt: null } });
      continue;
    }
    if (run.dmAccount.automationsPausedAt) continue;
    // The channel's per-hour cap.
    const cap = run.dmAccount.replyHourlyCap ?? 30;
    const lastHour = await prisma.dmAutomationRun.findMany({
      where: { dmAccountId: run.dmAccountId, status: { in: ANSWERED }, test: false, sentAt: { gte: new Date(now.getTime() - HOUR) } },
      select: { sentAt: true },
    });
    const slot = hourlyNextSlot(lastHour.map((r) => r.sentAt!).filter(Boolean), cap, now);
    if (slot) {
      await wait(run, slot, `Queued: this channel already posted ${cap} ${cap === 1 ? "reply" : "replies"} in the last hour (its cap).`);
      out.waiting++;
      continue;
    }
    // YouTube's daily project quota.
    if (run.dmAccount.platform === "youtube") {
      const q = await youtubeQuota(prisma, now);
      if (!q.canReply) {
        await wait(run, new Date(new Date(q.resetsAt).getTime() + 60_000), QUOTA_WAIT);
        out.waiting++;
        continue;
      }
    }
    // Take the lease, then send; another tick seeing it now skips it.
    const took = await prisma.dmAutomationRun.updateMany({ where: { id: run.id, status: "queued", retryAt: run.retryAt }, data: { retryAt: new Date(now.getTime() + LEASE_MS) } });
    if (!took.count) continue;
    const r = await sendReply(zernio, run, a, now, lastUsed).catch(async (e: unknown) => {
      console.error("[comment-triggers] send", run.id, msg(e));
      return "error" as const;
    });
    if (r === "sent") out.sent++;
    else if (r === "waiting") out.waiting++;
    else out.failed++;
  }
  out.checked = await checkHeldReplies(zernio, now);
  return out;
}

async function wait(run: { id: string }, at: Date, reason: string): Promise<void> {
  await prisma.dmAutomationRun.update({ where: { id: run.id }, data: { status: "queued", retryAt: at, reason } });
}

/** The rule after one outcome: the failure streak, and a pause once it reaches the rule's limit. */
async function ruleOutcome(a: DmAutomation, outcome: "ok" | FailKind, reason: string | null, now: Date): Promise<void> {
  const next = afterOutcome({ consecutiveFailures: a.consecutiveFailures ?? 0, autoPauseAfter: a.autoPauseAfter ?? 5 }, outcome);
  if (next.consecutiveFailures === (a.consecutiveFailures ?? 0) && !next.pause) return;
  await prisma.dmAutomation.update({
    where: { id: a.id },
    data: {
      consecutiveFailures: next.consecutiveFailures,
      ...(next.pause && outcome !== "ok" ? { status: "paused", autoPausedAt: now, pauseReason: pausedReasonText(next.consecutiveFailures, outcome, reason) } : {}),
    },
  });
  a.consecutiveFailures = next.consecutiveFailures;
  if (next.pause) Object.assign(a, { status: "paused", autoPausedAt: now });
}

/** One queued reply, sent now. */
async function sendReply(zernio: CommentZernio, run: DueRun, a: DmAutomation & { socialAccount: { providerAccountId: string | null } }, now: Date, lastUsed = new Map<string, number>()): Promise<"sent" | "waiting" | "failed"> {
  const platform = run.dmAccount.platform;
  const accountId = a.socialAccount.providerAccountId;
  const postId = run.mediaId!;
  const commentId = run.commentId!;
  const cfg = configOf((a.published ?? {}) as Record<string, unknown>);
  const keyword = keywordHit(cfg, run.text) || cfg.keywords[0] || null;
  const video = await linkedVideoFor(prisma, a);
  const formLink = await formLinkFor(prisma, a, keyword);
  const slug = await landingSlugFor(prisma, a.linkedPostId);
  const fill = (t: string) => fillFormLink(fillVideo(fillKeywordSlug(fillText(t, { name: null, username: run.username }), { keyword, slug }), video), formLink, cfg.appendFormLink);
  // Rotate the variants: never the one this rule used last on the same video.
  const pool = replyPool(cfg);
  const useKey = `${a.id}:${postId}`;
  const last = lastUsed.has(useKey)
    ? lastUsed.get(useKey)!
    : ((await prisma.dmAutomationRun.findFirst({ where: { automationId: a.id, mediaId: postId, variant: { not: null }, id: { not: run.id } }, orderBy: { sentAt: "desc" }, select: { variant: true } }))?.variant ?? null);
  const variant = pickRotating(pool.length, last);
  const publicText = pool[variant] ? fill(pool[variant]!) : null;
  const dmText = fill(cfg.steps[0]?.text ?? "");
  const finish = (data: Prisma.DmAutomationRunUpdateInput) => prisma.dmAutomationRun.update({ where: { id: run.id }, data });
  const count = (field: "sentCount" | "failedCount") =>
    prisma.dmAutomation.update({ where: { id: a.id }, data: { runCount: { increment: 1 }, [field]: { increment: 1 }, lastRunAt: now } });
  const reply = (text: string) => zernio.replyToComment(postId, { accountId: accountId!, message: text, commentId });
  if (!accountId) return fail(run, a, "unknown", "The account is not connected through Zernio any more", now, count);

  const ok = async (data: { text: string; viaZernio: boolean; id: string | null; publicReply: boolean; note?: string | null; status?: "replied" | "sent" }) => {
    const youtubeLink = platform === "youtube" && data.publicReply && hasLink(data.text);
    if (data.publicReply) lastUsed.set(useKey, variant);
    await finish({
      status: data.status ?? "replied",
      reason: data.note ?? null,
      sentAt: now,
      ...(data.publicReply ? { publicReplyAt: now } : {}),
      messageId: data.id,
      replyText: data.text.slice(0, 1000),
      variant: data.publicReply ? variant : null,
      failKind: null,
      retryAt: null,
      attempts: { increment: 1 },
      // A YouTube reply with a link is looked at again: held for review means Needs approval.
      ...(youtubeLink ? { checkAt: new Date(now.getTime() + (data.viaZernio ? 12 : 3) * 60_000) } : {}),
    });
    if (platform === "youtube" && data.publicReply) await recordYouTubeUnits(prisma, data.viaZernio ? YT_REPLY_UNITS : 0, 1, now);
    await count("sentCount");
    await ruleOutcome(a, "ok", null, now);
    return "sent" as const;
  };

  // TikTok, YouTube: a public reply variant is the answer.
  if (deliveryOf(platform) === "reply") {
    if (!publicText) return fail(run, a, "unknown", "The rule has no reply text", now, count);
    const note = platform === "tiktok" && process.env.TIKTOK_COMMENT_TO_MESSAGE === "1" ? tiktokDmPath().why : null;
    if (env.DM_AUTOMATIONS_DRY_RUN) {
      await finish({ status: "dry_run", reason: `Dry run: would reply "${publicText.slice(0, 120)}"`, variant, replyText: publicText.slice(0, 1000), sentAt: now, retryAt: null });
      return "sent";
    }
    try {
      const r = await reply(publicText);
      return ok({ text: publicText, viaZernio: true, id: r.commentId, publicReply: true, note });
    } catch (e) {
      if (platform !== "youtube") return failed(run, a, e, null, now, count);
      try {
        const r = await youtubeNativeReply(run.dmAccount.socialAccountId, commentId, publicText);
        return ok({ text: publicText, viaZernio: false, id: r.id, publicReply: true, note: `Replied through YouTube directly: Zernio said ${msg(e)}`.slice(0, 500) });
      } catch (e2) {
        // Classify by YouTube's own answer when it gave one, else by Zernio's.
        return failed(run, a, /no Google connection|not configured/.test(msg(e2)) ? e : e2, `The reply failed: ${msg(e)}; YouTube directly: ${msg(e2)}`, now, count);
      }
    }
  }

  // X: the DM in an existing chat, else the public reply variant when allowed.
  let chat: string | null = null;
  try {
    const profileId = run.automation!.client.providerProfileId;
    if (profileId) for (const c of await zernio.conversations(profileId, { accountId, platform: "twitter", limit: 100 })) {
      if (c.participantId === run.contactExternalId) chat = c.id;
    }
  } catch (e) {
    console.error(`[comment-triggers] could not read X chats: ${msg(e)}`);
  }
  if (env.DM_AUTOMATIONS_DRY_RUN) {
    const what = chat ? `a DM: "${dmText.slice(0, 120)}"` : cfg.replyIfDmFails ? `a public reply: "${(publicText ?? dmText).slice(0, 120)}"` : "nothing (no chat)";
    await finish({ status: "dry_run", reason: `Dry run: would send ${what}`, sentAt: now, retryAt: null });
    return "sent";
  }
  let dmError: string | null = chat ? null : NO_X_CHAT;
  if (chat) {
    try {
      await zernio.sendMessage(chat, { accountId, message: dmText });
    } catch (e) {
      dmError = msg(e);
    }
  }
  if (!dmError) {
    const done = await ok({ text: dmText, viaZernio: true, id: null, publicReply: false, status: "sent" });
    if (cfg.publicReplyOn && publicText) {
      try {
        await reply(publicText);
        lastUsed.set(useKey, variant);
        await finish({ publicReplyAt: new Date(), variant });
      } catch (e) {
        await finish({ reason: `DM sent; the public reply failed: ${msg(e)}` });
      }
    }
    return done;
  }
  if (cfg.replyIfDmFails) {
    const text = publicText ?? dmText;
    try {
      const r = await reply(text);
      return ok({ text, viaZernio: true, id: r.commentId, publicReply: true, note: `Public reply instead: ${dmError}` });
    } catch (e) {
      return failed(run, a, e, `${dmError}; the public reply failed too: ${msg(e)}`, now, count);
    }
  }
  return fail(run, a, "unknown", dmError, now, count);
}

type Counter = (field: "sentCount" | "failedCount") => Promise<unknown>;

/** A send error: quota and rate limits wait in the queue; anything else fails, classified. */
async function failed(run: DueRun, a: DmAutomation, e: unknown, reason: string | null, now: Date, count: Counter): Promise<"waiting" | "failed"> {
  const text = msg(e);
  const kind = classifyFailure(text);
  if (kind === "quota") {
    await markQuotaSpent(prisma, now);
    const q = await youtubeQuota(prisma, now);
    await prisma.dmAutomationRun.update({ where: { id: run.id }, data: { attempts: { increment: 1 } } });
    await wait(run, new Date(new Date(q.resetsAt).getTime() + 60_000), QUOTA_WAIT);
    return "waiting";
  }
  if (kind === "rate_limited" && run.attempts < 4) {
    await prisma.dmAutomationRun.update({ where: { id: run.id }, data: { attempts: { increment: 1 } } });
    await wait(run, new Date(now.getTime() + 15 * 60_000 * (run.attempts + 1)), RATE_WAIT);
    return "waiting";
  }
  return fail(run, a, kind, reason ?? `The reply failed: ${text}`, now, count);
}

async function fail(run: DueRun, a: DmAutomation, kind: FailKind, reason: string, now: Date, count: Counter): Promise<"failed"> {
  await prisma.dmAutomationRun.update({ where: { id: run.id }, data: { status: "failed", failKind: kind, reason: `${FAIL_INFO[kind].label}: ${reason}`.slice(0, 500), retryAt: null, attempts: { increment: 1 } } });
  await count("failedCount");
  await ruleOutcome(a, kind, reason, now);
  return "failed";
}

/**
 * Held-for-review detection (L1): a YouTube reply with a link, looked at
 * again once it is due. With the channel's own Google connection, comments.list
 * by id (moderationStatus, owner only); else the comment's thread through
 * Zernio. Held, hidden or not there: Needs approval, with the way to approve
 * it. Each look counts against the quota.
 */
export async function checkHeldReplies(zernio: CommentZernio, now = new Date()): Promise<number> {
  const due = await prisma.dmAutomationRun.findMany({
    where: { status: "replied", checkedAt: null, checkAt: { lte: now }, dmAccount: { platform: "youtube" } },
    take: 20,
    include: { dmAccount: true, automation: { include: { client: { select: { name: true, providerProfileId: true } }, socialAccount: { select: { providerAccountId: true } } } } },
  });
  let n = 0;
  for (const run of due) {
    const a = run.automation;
    if (!a || !isOwnBrand(a.client.name)) continue;
    let verdict: "visible" | "held" | "unknown" = "unknown";
    try {
      const token = await googleToken(run.dmAccount.socialAccountId).catch(() => null);
      if (token && run.messageId) {
        const s = await ytCommentStatus(token, run.messageId); // counted by the fetch meter
        verdict = s === "visible" ? "visible" : "held";
      } else if (a.socialAccount.providerAccountId && run.mediaId) {
        const thread = await zernio.postComments(run.mediaId, a.socialAccount.providerAccountId, 100);
        await recordYouTubeUnits(prisma, YT_CHECK_UNITS, 0, now);
        const parent = thread.find((c) => c.id === run.commentId);
        if (parent) {
          const mine = parent.replies.find((r) => (run.messageId && r.id === run.messageId) || (r.isOwner && run.replyText && ownText(r.message) === ownText(run.replyText)));
          verdict = !mine || mine.isHidden ? "held" : "visible";
        }
      }
    } catch (e) {
      console.error("[comment-triggers] held check", run.id, msg(e));
      continue; // Try again on the next tick.
    }
    n++;
    if (verdict !== "held") {
      await prisma.dmAutomationRun.update({ where: { id: run.id }, data: { checkedAt: now } });
      continue;
    }
    await prisma.dmAutomationRun.update({ where: { id: run.id }, data: { checkedAt: now, status: "needs_approval", failKind: "held", reason: HELD_REASON } });
    await ruleOutcome(a, "held", HELD_REASON, now);
  }
  return n;
}
