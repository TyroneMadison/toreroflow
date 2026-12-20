import type { FastifyInstance } from "fastify";
import { createWriteStream, promises as fs } from "node:fs";
import nodePath from "node:path";
import { pipeline } from "node:stream/promises";
import { fileLink } from "../files/link";
import {
  captionFor,
  composeCaption,
  carouselVerdict,
  checkCaption,
  decodeEscapes,
  instagramVideoError,
  INSTAGRAM_STORY_MAX_SECONDS,
  instagramLongformFit,
  measuredDurationSec,
  schedulePostSchema,
  scheduleTimeError,
  uploadSizeError,
  youtubeShortsBlockMessage,
  youtubeShortsPublishBlock,
  youtubeTitleFor,
  type Platform,
  isOwnBrand,
  linkedinVideoBlock,
  TORERONE_ONLY,
} from "@toreroflow/core";
import { ensureCaptionLanding } from "./landingPages";
import { linkedinFileProblems, probeDuration } from "@toreroflow/media";
import { getPrisma, cancelByKey, enqueue } from "@toreroflow/db";
import { enrichFieldsFrom, ZernioProvider } from "@toreroflow/publishers";
import { env } from "../env";
import { requireAuth } from "../plugins/requireAuth";
import { actingUserId, isViewer } from "../auth/actingUser";
import { sopReminder } from "../posts/sopReminder";
import { publishQueue, requeueFailedTarget, reuploadOptions } from "../posts/requeue";

/**
 * The name an operator typed for a video, or "" when they have not.
 *
 * Three field names because the shape was renamed twice: `hook` became
 * `title` became `name`. The read-time normalizer in media.ts maps them the
 * same way, so the queue and the upload list always agree about what a
 * video is called.
 */
export function draftName(draft: unknown): string {
  if (!draft || typeof draft !== "object") return "";
  const d = draft as { name?: unknown; title?: unknown; hook?: unknown };
  for (const v of [d.name, d.title, d.hook]) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

/** Whether every file a post publishes is still on disk: the video, or each carousel slide. */
async function mediaOnDisk(
  asset: { kind: string; storageKey: string; slideKeys: unknown; sourceDeletedAt: Date | null } | null,
): Promise<boolean> {
  if (!asset || asset.sourceDeletedAt) return false;
  const keys = asset.kind === "carousel" && Array.isArray(asset.slideKeys) ? (asset.slideKeys as string[]) : [asset.storageKey];
  if (!keys.length || keys.some((k) => !k || k === "pending")) return false;
  const found = await Promise.all(
    keys.map((k) => fs.access(nodePath.join(env.STORAGE_DIR, k)).then(() => true, () => false)),
  );
  return found.every(Boolean);
}

export async function postRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  const zernio =
    env.PUBLISH_PROVIDER === "zernio" && env.PUBLISH_PROVIDER_API_KEY
      ? new ZernioProvider(env.PUBLISH_PROVIDER_API_KEY)
      : null;

  app.addHook("onRequest", requireAuth);

  /**
   * Whether this video fits a long-form Instagram reel, with the file size
   * the screen cannot see and, given an Instagram account, how much of its
   * 24 hour publishing allowance is left. The same check the schedule route
   * refuses on, so the warning and the refusal agree.
   */
  app.get<{ Params: { id: string }; Querystring: { accountId?: string; crop916?: string } }>(
    "/media/:id/instagram-fit",
    async (request, reply) => {
      const asset = await prisma.mediaAsset.findFirst({
        where: { id: request.params.id, client: { agencyId: request.user.agencyId, deletedAt: null } },
        include: { client: { include: { socialAccounts: { where: { deletedAt: null } } } } },
      });
      if (!asset) return reply.status(404).send({ error: "asset not found" });
      const bytes = await fs
        .stat(nodePath.join(env.STORAGE_DIR, asset.storageKey))
        .then((st) => st.size, () => null);
      const fit = instagramLongformFit({ ...asset, bytes, crop916: request.query.crop916 === "1" });
      const account = asset.client.socialAccounts.find(
        (a) => a.id === request.query.accountId && a.platform === "instagram",
      );
      let limit: { used: number; total: number } | null = null;
      if (zernio && account?.providerAccountId && account.tokensEncrypted === "provider:zernio") {
        // Informational: a provider hiccup must not hide the fit check.
        limit = await zernio.instagramPublishingLimit(account.providerAccountId).catch(() => null);
      }
      return { bytes, ...fit, limit };
    },
  );

  /** Schedule a processed video to one or more connected platforms. */
  app.post<{ Params: { id: string } }>("/media/:id/schedule", async (request, reply) => {
    const body = schedulePostSchema.parse(request.body);
    const asset = await prisma.mediaAsset.findFirst({
      where: {
        id: request.params.id,
        client: { agencyId: request.user.agencyId, deletedAt: null },
      },
      include: {
        client: { include: { socialAccounts: { where: { deletedAt: null } } } },
      },
    });
    if (!asset) return reply.status(404).send({ error: "asset not found" });
    if (asset.status !== "ready") {
      return reply.status(409).send({ error: "asset is still processing" });
    }
    // The client's SOP is a gentle reminder, never a block: scheduling goes
    // ahead, and the response nudges when the caller did not confirm it.
    const reminder = sopReminder(asset.client, body.sopAcknowledged);

    const scheduledAt = new Date(body.scheduledAt);
    /*
     * A past time is not a harmless typo here. The publish worker runs a job
     * whose moment has already gone as soon as it is queued, so scheduling for
     * yesterday publishes to a client's account immediately, and that is not
     * something an apology undoes.
     */
    const whenError = scheduleTimeError(scheduledAt);
    if (whenError) {
      return reply.status(400).send({ error: "invalid scheduledAt", detail: whenError });
    }

    /*
     * Two ways to say where this goes. accountIds is the precise one: the
     * picker sends the exact accounts ticked, which is what makes two pages
     * on one platform two separate destinations. platforms alone is the
     * older form, and its "first connected account per platform" resolution
     * is kept for callers that predate accounts being distinguishable.
     */
    const accounts = body.accountIds
      ? body.accountIds.map((id) => {
          const account = asset.client.socialAccounts.find(
            (a) => a.id === id && a.status === "connected",
          );
          return { platform: account?.platform as Platform, account };
        })
      : body.platforms.map((platform) => {
          const account = asset.client.socialAccounts.find(
            (a) => a.platform === platform && a.status === "connected",
          );
          return { platform, account };
        });
    const missing = accounts.filter((a) => !a.account);
    if (missing.length) {
      return reply.status(400).send({
        error: body.accountIds
          ? "an account in this schedule is not connected"
          : `not connected: ${missing.map((a) => a.platform).join(", ")}`,
      });
    }
    // X accounts exist for keyword triggers (J1); nothing posts to X from the calendar.
    if (accounts.some((a) => a.platform === "x")) {
      return reply.status(400).send({ error: "Toreroflow does not post to X from the calendar.", reason: "not_a_publish_platform" });
    }
    // LinkedIn (J2) is Torerone only, and a personal profile takes one video of 3 seconds to 10 minutes.
    if (accounts.some((a) => a.platform === "linkedin")) {
      if (!isOwnBrand(asset.client.name)) {
        return reply.status(403).send({ error: TORERONE_ONLY, reason: "torerone_only" });
      }
      const block = linkedinVideoBlock({ kind: asset.kind, durationSec: asset.durationSec });
      if (block) return reply.status(400).send({ error: "does not fit LinkedIn", detail: block });
      // L3 item 26: the file itself (container, codecs, size, length, frame size, shape, frame rate), before anything is queued.
      // A file not on disk is left to the publish job, which checks again right before the upload (as the size check does).
      const file = asset.kind === "video" && asset.storageKey && !asset.sourceDeletedAt ? nodePath.join(env.STORAGE_DIR, asset.storageKey) : null;
      if (file && (await fs.access(file).then(() => true, () => false))) {
        const problems = await linkedinFileProblems(file);
        if (problems.length) return reply.status(400).send({ error: "does not fit LinkedIn", detail: problems.join(" "), reason: "linkedin_preflight" });
      }
    }

    /*
     * A file the provider will refuse, refused here instead.
     *
     * Publishing is hours away and nothing about the size changes in between,
     * so waiting to find out costs the slot and nothing else: a 506MB export
     * sat in the queue until its moment, failed with "Video file too large for
     * Instagram Reels", and by then the video could not be re-cut in time for
     * the post it was meant to be.
     *
     * Measured off disk rather than read from the asset, which carries no size
     * column, so videos uploaded long before this existed are checked too.
     *
     * The whole schedule is refused, not the oversized platform alone. Queueing
     * three platforms and quietly dropping the fourth is the shape of failure
     * this is here to remove, not one to introduce somewhere new.
     */
    let sourceBytes: number | null = null;
    if (asset.kind === "video" && !asset.sourceDeletedAt) {
      let bytes: number | null = null;
      try {
        bytes = (await fs.stat(nodePath.join(env.STORAGE_DIR, asset.storageKey))).size;
      } catch {
        /*
         * Unreadable is not oversized. The publish path already reports a
         * missing file in its own words, and refusing a schedule because this
         * could not stat the video would block a post over a storage hiccup.
         */
      }
      if (bytes !== null) {
        for (const { platform } of accounts) {
          // A long-form reel gets an Instagram copy made under the cap instead.
          if (platform === "instagram" && body.instagram?.longform) continue;
          const tooLarge =
            platform === "instagram" ? instagramVideoError(null, bytes) : uploadSizeError(platform, bytes);
          if (tooLarge) return reply.status(400).send({ error: tooLarge });
        }
      }
      sourceBytes = bytes;
    }

    /*
     * Long-form Instagram: up to 15 minutes, any size (a copy is made), and
     * the same check the screen showed, so its refusal and ours agree.
     */
    const igLongform =
      Boolean(body.instagram?.longform) && accounts.some(({ platform }) => platform === "instagram");
    const igFit = igLongform
      ? instagramLongformFit({ ...asset, bytes: sourceBytes, crop916: body.instagram?.crop916 })
      : null;
    if (igFit?.blocks.length) {
      return reply.status(400).send({ error: "does not fit Instagram", detail: igFit.blocks.join(" ") });
    }
    // YouTube and Instagram long-form together go out as one provider post.
    const combined = igLongform && accounts.some(({ platform }) => platform === "youtube");

    // Older rows carry {hook, caption} or a `title` that used to mean both
    // the YouTube title and everyone's caption. Fold them onto `name`, which
    // is what every field falls back to, so nothing already drafted changes.
    const stored =
      (asset.draftCopy as {
        name?: string;
        title?: string;
        hook?: string;
        description?: string;
        caption?: string;
        youtubeTitle?: string;
        youtubeDescription?: string;
        hashtags?: string[];
      } | null) ?? {};
    const decodeEscapes = (v: string): string =>
      v.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
    const draft = {
      name: decodeEscapes(stored.name ?? stored.title ?? stored.hook ?? ""),
      description: decodeEscapes(stored.description ?? stored.caption ?? ""),
      youtubeTitle: decodeEscapes(stored.youtubeTitle ?? ""),
      youtubeDescription: decodeEscapes(stored.youtubeDescription ?? ""),
    };
    // An explicit caption in the request replaces the body every platform
    // receives, which is what this field has always meant. It does not touch
    // YouTube's title: that is a separate field with its own input.
    const captionOverride = body.caption ? decodeEscapes(body.caption) : "";
    // The client's caption block (and keyword line) goes under every caption
    // and description, here, so the app and bots get it alike. YouTube's
    // title is left alone.
    const withBlock = (caption: string): string =>
      caption
        ? composeCaption(
            { caption, title: draft.name, cardName: body.cardName, useBlock: body.captionBlock },
            asset.client,
          )
        : caption;
    const hashtags = (body.hashtags ?? stored.hashtags ?? []).map(decodeEscapes);
    // Collaborators arrive as typed usernames; strip the @ some people type.
    const igOptions = body.instagram
      ? {
          ...body.instagram,
          collaborators: body.instagram.collaborators
            ?.map((c) => c.trim().replace(/^@/, ""))
            .filter(Boolean),
        }
      : undefined;

    const ytOptions = body.youtube;
    // The wizard's own editor wins over draft-derived copy where it spoke.
    const youtubeBody =
      withBlock(ytOptions?.description || captionOverride || captionFor("youtube", draft));

    /*
     * A YouTube upload never leaves here with an empty description.
     *
     * Sending nothing does not produce an empty description on the channel,
     * it produces whatever the provider decides to write: one real upload
     * went out reading "Video uploaded via social media scheduler". The
     * fallback chain covers every case where the operator wrote anything at
     * all, so reaching here means the video has no name, no description and
     * no title, which is not something to publish to a client's channel and
     * quietly let someone else caption.
     */
    /*
     * A carousel is images, and Instagram and TikTok are the platforms that
     * take them here. Refused at schedule time rather than at publish, where
     * it would fail hours later against a client's account with nobody
     * watching. Instagram takes up to 10 items as a plain media list; TikTok
     * takes them as a photo post (its docs allow 35, but one limit keeps
     * every message in this app true). YouTube, Facebook and Snapchat stay
     * out until one has actually gone through them and been looked at.
     */
    if (asset.kind === "carousel") {
      const wrong = accounts.filter(
        ({ platform }) => platform !== "instagram" && platform !== "tiktok",
      );
      if (wrong.length) {
        return reply.status(400).send({
          error: "carousels go to Instagram or TikTok",
          detail: `A carousel is a set of images and only Instagram and TikTok take them here, so ${wrong
            .map((w) => w.platform)
            .join(" and ")} cannot be part of this one.`,
        });
      }

      /*
       * The composition rules, enforced where the builder already warned.
       * The builder disables the ineligible platform live, but a request is
       * not the builder, and a publish failure hours later on a client's
       * account is the expensive way to learn these.
       */
      const slides = Array.isArray(asset.slideKeys) ? (asset.slideKeys as string[]) : [];
      const verdict = carouselVerdict(
        slides.map((k) => ({ kind: /\.(mp4|mov)$/i.test(k) ? "video" : "image" })),
      );
      if (accounts.some(({ platform }) => platform === "instagram") && !verdict.instagram.eligible) {
        return reply
          .status(400)
          .send({ error: "too many for Instagram", detail: verdict.instagram.reason });
      }
      if (accounts.some(({ platform }) => platform === "tiktok") && !verdict.tiktok.eligible) {
        return reply
          .status(400)
          .send({ error: "TikTok cannot take this set", detail: verdict.tiktok.reason });
      }
    }

    if (accounts.some(({ platform }) => platform === "youtube") && !youtubeBody) {
      return reply.status(400).send({
        error: "youtube needs words",
        detail:
          "Give this video a name or a description before scheduling it to YouTube. An empty description gets filled in by the scheduler, and that text ends up on your client's channel.",
      });
    }

    /*
     * "Also share to my story" is a second Instagram post, not a setting on
     * the reel: Instagram treats them as different things and gives a story
     * none of the reel's options. So it becomes its own target, carrying the
     * story flag, alongside the reel.
     */
    const igAccount = accounts.find((a) => a.platform === "instagram");
    const wantsStory = Boolean(igOptions?.alsoStory) && Boolean(igAccount) && !igLongform;

    /*
     * Instagram takes a single video as a reel and nothing else, up to 15
     * minutes. There is no feed-video road for anything longer (the provider
     * makes every single video a reel), so a longer one is refused here, in
     * words, rather than failing at publish hours later.
     */
    const igTooLong = igAccount && !igLongform && asset.kind === "video" ? instagramVideoError(asset.durationSec) : null;
    if (igTooLong) {
      return reply.status(400).send({ error: "too long for Instagram", detail: igTooLong });
    }

    /*
     * YouTube Shorts stop at 3:00. The schedule screen disables the Shorts
     * switch for a longer video; this is the same refusal for a request that
     * skipped the screen. A long-form YouTube upload is a different post and
     * is not checked here. The length is the file's, from ffprobe, with the
     * stored measurement only when the file cannot be read.
     */
    if (asset.kind === "video" && accounts.some(({ platform }) => platform === "youtube")) {
      const probed =
        asset.sourceDeletedAt || !asset.storageKey
          ? null
          : await probeDuration(nodePath.join(env.STORAGE_DIR, asset.storageKey));
      const durationSec = measuredDurationSec(probed, asset.durationSec);
      const shortsBlock = youtubeShortsPublishBlock({
        platform: "youtube",
        format: asset.format,
        kind: asset.kind,
        durationSec,
      });
      if (shortsBlock) {
        return reply.status(400).send({
          error: shortsBlock,
          detail: durationSec != null ? youtubeShortsBlockMessage(durationSec) : shortsBlock,
        });
      }
    }

    if (wantsStory && asset.durationSec != null && asset.durationSec > INSTAGRAM_STORY_MAX_SECONDS) {
      // Refused here rather than at publish, where it would fail hours later
      // against a client's account with nobody watching.
      return reply.status(400).send({
        error: "too long for a story",
        detail: `Instagram stories stop at ${INSTAGRAM_STORY_MAX_SECONDS} seconds and this video is ${Math.round(asset.durationSec)}. Schedule it without the story, or trim it first.`,
      });
    }

    /*
     * Caption limits, on the words that actually post: the caption with the
     * client's block under it and the hashtags after it, the way the worker
     * joins them. The screens block the same thing live; this is the refusal
     * for anything that skipped them, a bot included.
     */
    const tagLine = hashtags.map((h) => `#${h.replace(/^#/, "")}`).join(" ");
    const photo = asset.kind === "carousel";
    // L3 item 25: LinkedIn's own box, posted exactly as typed (no caption block).
    const linkedinCaption = body.linkedin ? decodeEscapes(body.linkedin.caption).trim() : null;
    const captionOf = (platform: Platform): string =>
      platform === "linkedin" && linkedinCaption !== null ? linkedinCaption : withBlock(captionOverride || captionFor(platform, draft));
    for (const { platform } of accounts) {
      if (platform !== "instagram" && platform !== "tiktok" && platform !== "linkedin") continue;
      const words = [captionOf(platform), tagLine].filter(Boolean).join("\n\n");
      const problems = checkCaption(platform, words, { photo }).problems;
      if (problems.length) {
        return reply.status(400).send({ error: `caption too long for ${platform}`, detail: problems.join(" ") });
      }
    }

    const createdById = await actingUserId(request);
    if (!createdById) return reply.status(401).send({ error: "unknown user" });
    // A named bot's posts go out under its own Zernio key when one is set.
    const viaBot = request.user.role === "bot" && request.user.bot ? { bot: request.user.bot } : {};

    const idea = body.ideaId
      ? await prisma.contentIdea.findFirst({ where: { id: body.ideaId, clientId: asset.clientId }, select: { id: true } })
      : null;

    const post = await prisma.post.create({
      data: {
        clientId: asset.clientId,
        mediaAssetId: asset.id,
        ideaId: idea?.id ?? null,
        createdById,
        status: "scheduled",
        targets: {
          create: accounts.map(({ platform, account }) => ({
            socialAccountId: account!.id,
            platform,
            caption: platform === "youtube" ? youtubeBody : captionOf(platform),
            hashtags,
            scheduledAt,
            status: "scheduled",
            options:
              platform === "instagram" && igOptions
                ? { instagram: igOptions, ...(combined ? { combined: true } : {}), ...viaBot }
                : platform === "youtube"
                  ? {
                      youtubeTitle: ytOptions?.title || youtubeTitleFor(draft),
                      ...(ytOptions ? { youtube: ytOptions } : {}),
                      ...(combined ? { combined: true } : {}),
                      ...viaBot,
                    }
                  : platform === "tiktok" && asset.kind === "carousel"
                    ? {
                        // A TikTok photo post has a title of its own (90
                        // chars, hashtags stripped by the platform) separate
                        // from the caption. The video's name is that title.
                        tiktokTitle: draft.name ? draft.name.slice(0, 90) : null,
                        ...(body.tiktok ? { tiktok: body.tiktok } : {}),
                        ...viaBot,
                      }
                    : platform === "tiktok" && body.tiktok
                      ? { tiktok: body.tiktok, ...viaBot }
                      : Object.keys(viaBot).length
                        ? viaBot
                        : undefined,
          })),
        },
      },
      include: { targets: true },
    });

    /*
     * L3 item 25: the LinkedIn box links to the video's landing page, filled
     * in before this calendar video existed. A link to a page that does not
     * exist yet makes the page now (the same one-per-video page Workflows
     * makes), before the publish job can run; if it came out under another
     * slug, the caption's link moves to it. A link to a page that already
     * exists is left as typed.
     */
    const liTarget = linkedinCaption !== null ? post.targets.find((t) => t.platform === "linkedin") : undefined;
    if (liTarget && linkedinCaption) {
      const fixed = await ensureCaptionLanding({ clientId: asset.clientId, postId: post.id, caption: linkedinCaption, createdById });
      if (fixed !== linkedinCaption) {
        liTarget.caption = fixed;
        await prisma.postTarget.update({ where: { id: liTarget.id }, data: { caption: fixed } });
      }
    }

    // Queued alongside the rest below, not separately: a target with no job
    // is a post that silently never happens.
    const storyTarget = wantsStory
      ? await prisma.postTarget.create({
          data: {
            postId: post.id,
            socialAccountId: igAccount!.account!.id,
            platform: "instagram",
            // Instagram does not display a story's caption, so storing one
            // here would suggest words that never appear.
            caption: null,
            hashtags: [],
            scheduledAt,
            status: "scheduled",
            options: { instagram: { story: true }, ...viaBot },
          },
        })
      : null;

    for (const target of [...post.targets, ...(storyTarget ? [storyTarget] : [])]) {
      // Keyed on the target so a reschedule can move this exact job, and so a
      // double submit cannot queue the same post twice.
      await enqueue(
        "publish",
        { targetId: target.id },
        {
          key: target.id,
          startAfter: scheduledAt,
          retryLimit: 3,
          retryDelaySeconds: 30,
          retryBackoff: true,
        },
      );
    }

    // Make the Instagram copy now, hours ahead of the slot, not at publish.
    if (igFit?.needsCopy) {
      await enqueue(
        "igcopy",
        { assetId: asset.id, crop916: body.instagram?.crop916 === true },
        { key: `igcopy:${asset.id}:${body.instagram?.crop916 ? "crop916" : "fit"}`, retryLimit: 2 },
      );
    }

    return reply.status(201).send({
      id: post.id,
      scheduledAt,
      ...(igFit ? { instagram: { needsCopy: igFit.needsCopy, warnings: igFit.warnings } } : {}),
      ...(reminder ? { sopReminder: reminder } : {}),
      targets: post.targets.map((t) => ({
        id: t.id,
        platform: t.platform,
        status: t.status,
      })),
    });
  });

  /** Post targets for calendar and queue views. */
  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>(
    "/clients/:id/posts",
    async (request, reply) => {
      const client = await prisma.client.findFirst({
        where: {
          id: request.params.id,
          agencyId: request.user.agencyId,
          deletedAt: null,
        },
      });
      if (!client) return reply.status(404).send({ error: "client not found" });

      const from = request.query.from ? new Date(request.query.from) : undefined;
      const to = request.query.to ? new Date(request.query.to) : undefined;
      const targets = await prisma.postTarget.findMany({
        where: {
          post: {
            clientId: client.id,
            deletedAt: null,
            // Saved drafts (S5) are not on the calendar until scheduled.
            status: { not: "draft" },
            /*
             * A window picks posts, not targets: every platform of a post with
             * any platform inside it comes back, so the calendar's one card per
             * post keeps all its icons when one platform sits past the edge.
             */
            ...(from || to
              ? { targets: { some: { scheduledAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } } }
              : {}),
          },
        },
        orderBy: { scheduledAt: "asc" },
        include: {
          post: { include: { mediaAsset: true } },
          socialAccount: { select: { handle: true } },
        },
      });
      // Posts the Drive auto-post made (Workflows). Only its import rows point at a
      // post, so this marks every one, including those from before the flag existed.
      const fromDrive = new Set(
        (
          await prisma.driveImport.findMany({
            where: { clientId: client.id, postId: { in: [...new Set(targets.map((t) => t.postId))] } },
            select: { postId: true },
          })
        ).map((r) => r.postId),
      );
      return targets.map((t) => ({
        id: t.id,
        postId: t.postId,
        platform: t.platform,
        // Tells two accounts on one platform apart, e.g. a Drive post to several Instagrams.
        accountHandle: t.socialAccount?.handle ?? null,
        status: t.status,
        scheduledAt: t.scheduledAt,
        publishedAt: t.publishedAt,
        error: t.error,
        /*
         * The platform's own id and link for a published post.
         *
         * Exposed so the app can send an operator straight to the video on the
         * platform. YouTube is the reason: its Shorts "Related video" pin has
         * no API on anyone's side, so the only way to set one is by hand in
         * Studio, and a deep link is the difference between that being a
         * two-click job and a hunt through a channel.
         */
        remotePostId: t.remotePostId,
        remoteUrl: t.remoteUrl,
        /*
         * The long-form wizard's afterlife, distilled for the calendar card:
         * what a human still has to do in Studio, and where the automatic
         * metadata application stands. Null for everything that never went
         * through the wizard, which is every short-form post ever made.
         */
        youtube: (() => {
          if (t.platform !== "youtube") return null;
          const yt = ((t.options as Record<string, unknown> | null) ?? {}).youtube as
            | Record<string, unknown>
            | undefined;
          if (!yt) return null;
          const studioTasks = Array.isArray(yt.studioTasks)
            ? (yt.studioTasks as string[]).filter((x) => typeof x === "string")
            : [];
          const wantsEnrich = enrichFieldsFrom(t.options) !== null || Boolean(yt.captions);
          const abTestRaw = yt.abTest as
            | {
                state?: string;
                periodDays?: number;
                startedAt?: string;
                applied?: string | null;
                note?: string;
                result?: unknown;
              }
            | undefined;
          const abTest =
            abTestRaw && typeof abTestRaw.state === "string"
              ? {
                  state: abTestRaw.state,
                  periodDays: abTestRaw.periodDays ?? 5,
                  startedAt: abTestRaw.startedAt ?? null,
                  applied: abTestRaw.applied ?? null,
                  note: abTestRaw.note ?? null,
                  result: (abTestRaw.result as Record<string, unknown> | undefined) ?? null,
                }
              : null;
          const enrich = yt.enrichedAt
            ? ({ state: "applied", detail: String(yt.enrichedAt) } as const)
            : typeof yt.enrichError === "string"
              ? ({ state: "error", detail: yt.enrichError } as const)
              : wantsEnrich
                ? ({ state: "pending", detail: null } as const)
                : null;
          if (!studioTasks.length && !enrich && !abTest) return null;
          return { studioTasks, enrich, abTest };
        })(),
        // Captions saved before emoji decoding landed still hold literal
        // "\uXXXX" text; clean them on the way out.
        caption: t.caption ? decodeEscapes(t.caption) : t.caption,
        // Appended under the caption at publish time, so an editor can show
        // them and nobody types them in a second time.
        hashtags: t.hashtags,
        // The title YouTube shows, stored on the target at schedule time.
        youtubeTitle:
          t.platform === "youtube"
            ? (((t.options as Record<string, unknown> | null) ?? {}).youtubeTitle as string | undefined) ?? null
            : null,
        // An Instagram trial reel (non-followers first). The calendar paints these teal.
        // Only what the publisher really sends as a trial: never a carousel, a
        // story, or a reel retried plain (instagramFeedPost), which went to every follower.
        trial: (() => {
          const o = (t.options as { instagram?: { trial?: unknown; story?: unknown }; instagramFeedPost?: unknown } | null) ?? {};
          return (
            t.platform === "instagram" &&
            o.instagram?.trial === true &&
            o.instagram.story !== true &&
            o.instagramFeedPost !== true &&
            t.post.mediaAsset?.kind !== "carousel"
          );
        })(),
        // Made by the Drive auto-post. The calendar paints these violet, over the trial teal.
        drive: fromDrive.has(t.postId),
        // Cleared from the queue card by the operator; still on the calendar.
        queueDismissed: Boolean(
          ((t.options as Record<string, unknown> | null) ?? {}).queueDismissedAt,
        ),
        // Renaming goes through the video's own draft, shared by every
        // platform it was scheduled to.
        mediaAssetId: t.post.mediaAssetId,
        // The typed name when there is one, so the queue and calendar stop
        // showing raw file names.
        assetName:
          draftName(t.post.mediaAsset?.draftCopy) ||
          t.post.mediaAsset?.originalName ||
          "post",
        // video | carousel, with the slide count, so the queue and calendar
        // can mark a set of images as what it is instead of dressing it as a
        // video.
        assetKind: t.post.mediaAsset?.kind ?? "video",
        slideCount: Array.isArray(t.post.mediaAsset?.slideKeys)
          ? (t.post.mediaAsset.slideKeys as unknown[]).length
          : 0,
        // Null once the images were swept a month after posting, the same as
        // the upload list. This is the calendar and the queue, so it is where
        // a link to a deleted file would be most visible: every past card
        // would draw a broken image instead of quietly losing its picture.
        thumbUrl:
          t.post.mediaAsset && !t.post.mediaAsset.thumbDeletedAt
            ? t.post.mediaAsset.coverKey
              ? fileLink(t.post.mediaAsset.coverKey)
              : fileLink(`${t.post.clientId}/${t.post.mediaAsset.id}/thumb.jpg`)
            : null,
      }));
    },
  );

  /**
   * Move one platform of a post and replace its delayed job. The calendar's
   * details panel moves each platform on its own through this, and dragging a
   * card calls it once for every platform that can still move.
   */
  app.patch<{ Params: { id: string } }>(
    "/posts/targets/:id/reschedule",
    async (request, reply) => {
      const body = (request.body ?? {}) as { scheduledAt?: string };
      const when = body.scheduledAt ? new Date(body.scheduledAt) : null;
      // Same rule as scheduling, and it has to be repeated because dragging a
      // card across the calendar reaches this route and never the other one.
      const whenError = when
        ? scheduleTimeError(when)
        : "That is not a valid date and time.";
      if (!when || whenError) {
        return reply.status(400).send({ error: "invalid scheduledAt", detail: whenError });
      }
      const target = await prisma.postTarget.findFirst({
        where: {
          id: request.params.id,
          post: { client: { agencyId: request.user.agencyId } },
        },
      });
      if (!target) return reply.status(404).send({ error: "target not found" });
      const locked = () =>
        reply.status(409).send({ error: "only scheduled posts can move", detail: "Only scheduled posts can move. This one is already publishing, posted or locked." });
      if (target.status !== "scheduled") return locked();

      // The status is part of the write, so a post that starts publishing
      // between the read above and this line is refused, not moved mid-flight.
      const { count } = await prisma.postTarget.updateMany({
        where: { id: target.id, status: "scheduled" },
        data: { scheduledAt: when },
      });
      if (count === 0) return locked();
      // One statement, so unlike the old remove-then-add there is no instant
      // where this post is queued nowhere.
      await publishQueue.reschedule("publish", { targetId: target.id }, target.id, when);
      return { id: target.id, scheduledAt: when };
    },
  );

  /**
   * Rewrite one platform's caption before it goes out.
   *
   * The worker reads the caption when it publishes, so what is saved here is
   * what posts. Failed posts are editable too: a duplicate-content refusal is
   * often cured by changing the words before pressing Retry. The status check
   * sits inside the write so a post that starts publishing mid-edit is
   * refused rather than half-changed.
   */
  app.patch<{ Params: { id: string } }>("/posts/targets/:id/caption", async (request, reply) => {
    const body = (request.body ?? {}) as { caption?: unknown };
    if (typeof body.caption !== "string" || body.caption.length > 5000) {
      return reply
        .status(400)
        .send({ error: "invalid caption", detail: "A caption is text, 5,000 characters at most." });
    }
    const caption = body.caption.trim() || null;
    const { count } = await prisma.postTarget.updateMany({
      where: {
        id: request.params.id,
        status: { in: ["scheduled", "failed"] },
        post: { client: { agencyId: request.user.agencyId } },
      },
      data: { caption },
    });
    if (count === 0) {
      const exists = await prisma.postTarget.findFirst({
        where: { id: request.params.id, post: { client: { agencyId: request.user.agencyId } } },
        select: { id: true },
      });
      return exists
        ? reply.status(409).send({ error: "only scheduled or failed posts can change their caption" })
        : reply.status(404).send({ error: "target not found" });
    }
    return { id: request.params.id, caption };
  });

  /**
   * Retitle a YouTube upload before it goes out.
   *
   * The worker sends options.youtubeTitle as the video's title at publish, so
   * this is the one place it lives. Required and 100 characters at most,
   * because YouTube refuses both an empty title and a longer one. The status
   * is part of the write so a post that starts publishing mid-edit is refused.
   */
  app.patch<{ Params: { id: string } }>("/posts/targets/:id/youtube-title", async (request, reply) => {
    const body = (request.body ?? {}) as { title?: unknown };
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || title.length > 100) {
      return reply
        .status(400)
        .send({ error: "invalid title", detail: "A YouTube title is required, 100 characters at most." });
    }
    const target = await prisma.postTarget.findFirst({
      where: { id: request.params.id, post: { client: { agencyId: request.user.agencyId } } },
      select: { id: true, platform: true, status: true, options: true },
    });
    if (!target) return reply.status(404).send({ error: "target not found" });
    if (target.platform !== "youtube") {
      return reply.status(400).send({ error: "only a YouTube post has a YouTube title" });
    }
    const options = (target.options as Record<string, unknown> | null) ?? {};
    const { count } = await prisma.postTarget.updateMany({
      where: { id: target.id, status: { in: ["scheduled", "failed"] } },
      data: { options: { ...options, youtubeTitle: title } },
    });
    if (count === 0) {
      return reply.status(409).send({ error: "only scheduled or failed posts can change their title" });
    }
    return { id: target.id, youtubeTitle: title };
  });

  /** Target ids from a request body: strings only, a sane handful at most. */
  const idsFrom = (value: unknown): string[] | null => {
    if (!Array.isArray(value)) return null;
    const ids = [...new Set(value.filter((x): x is string => typeof x === "string"))];
    return ids.length > 0 && ids.length <= 100 ? ids : null;
  };

  /**
   * One caption onto many posts at once: the calendar's "every post that day".
   *
   * The ids come from the calendar rather than a date range, so exactly the
   * cards the operator was looking at change, with no timezone to disagree
   * about where a day starts. Instagram stories are skipped because Instagram
   * never shows a story's caption, and published posts are skipped by the
   * same status rule as the single edit.
   */
  app.post("/posts/targets/bulk-caption", async (request, reply) => {
    const body = (request.body ?? {}) as { targetIds?: unknown; caption?: unknown };
    const ids = idsFrom(body.targetIds);
    if (!ids || typeof body.caption !== "string" || body.caption.length > 5000) {
      return reply.status(400).send({
        error: "invalid request",
        detail: "Send the posts to change and a caption of 5,000 characters at most.",
      });
    }
    const caption = body.caption.trim() || null;
    const candidates = await prisma.postTarget.findMany({
      where: {
        id: { in: ids },
        status: { in: ["scheduled", "failed"] },
        post: { client: { agencyId: request.user.agencyId } },
      },
      select: { id: true, options: true },
    });
    const eligible = candidates
      .filter((t) => {
        const ig = ((t.options as Record<string, unknown> | null) ?? {}).instagram as
          | { story?: unknown }
          | undefined;
        return ig?.story !== true;
      })
      .map((t) => t.id);
    const { count } = eligible.length
      ? await prisma.postTarget.updateMany({
          where: { id: { in: eligible }, status: { in: ["scheduled", "failed"] } },
          data: { caption },
        })
      : { count: 0 };
    return { updated: count, skipped: ids.length - count };
  });

  /**
   * Clear failure notices off the queue card without touching the posts.
   *
   * The queue lists failures so they cannot go unseen; once seen, the
   * operator can dismiss them and the posts stay exactly where they are on
   * the calendar, failed and retryable. Only failures can be dismissed: an
   * upcoming post is the queue's actual content, not a notice about it.
   */
  app.post("/posts/targets/dismiss", async (request, reply) => {
    const ids = idsFrom(((request.body ?? {}) as { targetIds?: unknown }).targetIds);
    if (!ids) return reply.status(400).send({ error: "send the notices to clear" });
    const failed = await prisma.postTarget.findMany({
      where: {
        id: { in: ids },
        status: "failed",
        post: { client: { agencyId: request.user.agencyId } },
      },
      select: { id: true, options: true },
    });
    const at = new Date().toISOString();
    for (const t of failed) {
      await prisma.postTarget.update({
        where: { id: t.id },
        data: {
          options: { ...((t.options as Record<string, unknown> | null) ?? {}), queueDismissedAt: at },
        },
      });
    }
    return { dismissed: failed.length };
  });


  /**
   * One variant image for a thumbnail A/B test, parked beside the asset.
   *
   * Slot A is what runs first; the UI tells the operator to make it the
   * image that is live today (usually the cover they already picked), because
   * the first swap happens on the worker's daily pass and window A starts
   * counting at start time either way.
   */
  app.post<{ Params: { id: string; slot: string } }>(
    "/posts/targets/:id/ab-thumb/:slot",
    async (request, reply) => {
      const slot = request.params.slot;
      if (slot !== "a" && slot !== "b") {
        return reply.status(400).send({ error: "the slot is a or b" });
      }
      const target = await prisma.postTarget.findFirst({
        where: {
          id: request.params.id,
          post: { client: { agencyId: request.user.agencyId } },
        },
        include: { post: { select: { clientId: true, mediaAssetId: true } } },
      });
      if (!target) return reply.status(404).send({ error: "target not found" });
      if (target.platform !== "youtube") {
        return reply.status(400).send({ error: "thumbnail tests are YouTube only" });
      }
      if (!target.post.mediaAssetId) {
        return reply.status(400).send({ error: "this post has no media asset to file the image under" });
      }
      const file = await request.file();
      if (!file) return reply.status(400).send({ error: "no file uploaded" });
      const mime = file.mimetype;
      if (mime !== "image/jpeg" && mime !== "image/png") {
        return reply.status(400).send({ error: "the variant must be a JPEG or PNG" });
      }
      const ext = mime === "image/png" ? ".png" : ".jpg";
      const key = `${target.post.clientId}/${target.post.mediaAssetId}/ab-${slot}${ext}`;
      await pipeline(file.file, createWriteStream(nodePath.join(env.STORAGE_DIR, key)));
      if (file.file.truncated) {
        await fs.rm(nodePath.join(env.STORAGE_DIR, key), { force: true });
        return reply.status(413).send({ error: "file too large" });
      }
      // The other-extension leftover from an earlier pick would otherwise
      // shadow this one at rotation time.
      const other = nodePath.join(
        env.STORAGE_DIR,
        `${target.post.clientId}/${target.post.mediaAssetId}/ab-${slot}${ext === ".jpg" ? ".png" : ".jpg"}`,
      );
      await fs.rm(other, { force: true });
      return { key };
    },
  );

  /**
   * Start (or cancel) the test. The worker owns everything after this: it
   * swaps the images on its daily pass and reads the verdict out of the same
   * daily capture the analytics already write. Details in worker/abThumbs.ts.
   */
  app.post<{
    Params: { id: string };
    Body: { periodDays?: number; aKey?: string; bKey?: string };
  }>("/posts/targets/:id/ab-test", async (request, reply) => {
    const target = await prisma.postTarget.findFirst({
      where: {
        id: request.params.id,
        post: { client: { agencyId: request.user.agencyId } },
      },
    });
    if (!target) return reply.status(404).send({ error: "target not found" });
    if (target.platform !== "youtube" || target.status !== "posted") {
      return reply.status(400).send({ error: "tests run on published YouTube videos" });
    }
    const body = request.body ?? {};
    const periodDays = body.periodDays === 3 || body.periodDays === 7 ? body.periodDays : 5;
    if (!body.aKey || !body.bKey) {
      return reply.status(400).send({ error: "upload both variants first" });
    }
    /*
     * A test with no channel connection would sit "running" and rotate
     * nothing, silently, for its whole life. Refusing at the start with the
     * reason beats a fortnight of nothing happening.
     */
    const connection = await prisma.platformConnection.findFirst({
      where: { socialAccountId: target.socialAccountId, platform: "youtube", status: "active" },
      select: { id: true },
    });
    if (!connection) {
      return reply.status(400).send({
        error:
          "this channel has no direct connection, and the test cannot swap thumbnails without one. Send a connect link from Settings first",
      });
    }
    const options = (target.options as Record<string, unknown> | null) ?? {};
    const yt = (options.youtube as Record<string, unknown> | undefined) ?? {};
    const existing = yt.abTest as { state?: string } | undefined;
    if (existing?.state === "running") {
      return reply.status(409).send({ error: "a test is already running on this video" });
    }
    const abTest = {
      periodDays,
      startedAt: new Date().toISOString(),
      variants: { a: { key: body.aKey }, b: { key: body.bKey } },
      applied: null,
      state: "running",
    };
    await prisma.postTarget.update({
      where: { id: target.id },
      data: { options: { ...options, youtube: { ...yt, abTest } } as never },
    });
    return { ok: true, abTest };
  });

  app.delete<{ Params: { id: string } }>("/posts/targets/:id/ab-test", async (request, reply) => {
    const target = await prisma.postTarget.findFirst({
      where: {
        id: request.params.id,
        post: { client: { agencyId: request.user.agencyId } },
      },
    });
    if (!target) return reply.status(404).send({ error: "target not found" });
    const options = (target.options as Record<string, unknown> | null) ?? {};
    const yt = (options.youtube as Record<string, unknown> | undefined) ?? {};
    const test = yt.abTest as Record<string, unknown> | undefined;
    if (!test || test.state !== "running") {
      return reply.status(409).send({ error: "no running test on this video" });
    }
    await prisma.postTarget.update({
      where: { id: target.id },
      data: {
        options: {
          ...options,
          youtube: {
            ...yt,
            // Whatever image is live stays live; cancelling is not a rollback.
            abTest: { ...test, state: "cancelled", note: "Cancelled by the operator." },
          },
        } as never,
      },
    });
    return { ok: true };
  });

  /**
   * Put a failed target back on the queue, now.
   *
   * A retry moves scheduledAt to the present rather than keeping the time that
   * already passed, because publishTarget refuses to run a job more than a
   * minute ahead of its slot and the calendar should show when the video
   * actually goes out. That is a deliberate difference from the boot-time
   * re-queue, which leaves stale targets alone: this one is an operator
   * standing there choosing to send it late.
   *
   * `tiktokDraft` retries into the client's TikTok inbox instead of publishing.
   * It is the only same-day answer to TikTok's app-level daily cap, and it is
   * an explicit choice rather than an automatic fallback: the provider does not
   * document whether the inbox route escapes that cap, so guessing would spend
   * a second failure to find out and look like the retry itself was broken.
   */
  app.post<{ Params: { id: string }; Body: { tiktokDraft?: boolean } }>(
    "/posts/targets/:id/retry",
    async (request, reply) => {
      const target = await prisma.postTarget.findFirst({
        where: {
          id: request.params.id,
          post: { client: { agencyId: request.user.agencyId } },
        },
        include: { post: { select: { id: true } } },
      });
      if (!target) return reply.status(404).send({ error: "target not found" });
      /*
       * Only a failed target may be retried, and "publishing" is excluded on
       * purpose rather than by omission: that status means a container is in
       * flight at the platform and confirmPublishing is still waiting on it.
       * Re-queueing one is how a client gets the same video twice.
       */
      if (target.status !== "failed") {
        return reply
          .status(409)
          .send({ error: `only failed posts can be retried; this one is ${target.status}` });
      }

      const draft = request.body?.tiktokDraft === true;
      if (draft && target.platform !== "tiktok") {
        return reply.status(400).send({ error: "the inbox route is TikTok only" });
      }

      const when = await requeueFailedTarget({ id: target.id, postId: target.post.id, options: target.options }, draft);
      return { id: target.id, scheduledAt: when.toISOString(), tiktokDraft: draft };
    },
  );

  /**
   * Upload one platform of a post again, right now: the calendar's Re-upload.
   *
   * - Posted (or sent to the client): a new post with one target, a copy of
   *   this one, at this moment. The original and its published record stay.
   * - Failed: the same re-queue as Retry. It never reached the platform, so
   *   there is no history to keep and a copy would leave a dead card behind.
   * - Scheduled: this target moves to now and its delayed job is moved with
   *   it, in place (one upsert on the target's key), so nothing fires later.
   * - Publishing: refused, for the reason Retry refuses it.
   *
   * The app saves unsaved edits first, so whatever is stored is what goes.
   */
  app.post<{ Params: { id: string } }>("/posts/targets/:id/reupload", async (request, reply) => {
    if (await isViewer(request)) return reply.status(403).send({ error: "viewers cannot re-upload posts" });
    const target = await prisma.postTarget.findFirst({
      where: { id: request.params.id, post: { client: { agencyId: request.user.agencyId } } },
      include: {
        socialAccount: { select: { handle: true, status: true, deletedAt: true } },
        post: { include: { mediaAsset: true, client: { select: { pausedAt: true } } } },
      },
    });
    if (!target) return reply.status(404).send({ error: "target not found" });
    const inFlight = () =>
      reply.status(409).send({
        error: "already publishing",
        detail: "This post is uploading right now. Wait for it to finish, then re-upload it if you still need to.",
      });
    // In flight at the platform: re-queueing it is how a client gets the same video twice.
    if (target.status === "publishing") return inFlight();
    if (target.post.client.pausedAt) {
      return reply.status(409).send({
        error: "uploads are paused",
        detail: "Uploads for this brand are paused. Resume them, then re-upload.",
      });
    }
    // Checked here, because the worker would only find out after three failed tries.
    if (!(await mediaOnDisk(target.post.mediaAsset))) {
      return reply.status(409).send({
        error: "video unavailable",
        detail: "The video file for this post is no longer available, so it cannot be re-uploaded.",
      });
    }

    if (target.status === "failed") {
      const when = await requeueFailedTarget({ id: target.id, postId: target.postId, options: target.options });
      return { id: target.id, postId: target.postId, mode: "requeued", scheduledAt: when.toISOString() };
    }

    if (target.status === "scheduled") {
      const when = new Date();
      // The status is part of the write, so one that starts publishing mid-request is refused.
      const { count } = await prisma.postTarget.updateMany({
        where: { id: target.id, status: "scheduled" },
        data: { scheduledAt: when },
      });
      if (count === 0) return inFlight();
      await publishQueue.reschedule("publish", { targetId: target.id }, target.id, when);
      return { id: target.id, postId: target.postId, mode: "moved", scheduledAt: when.toISOString() };
    }

    // Posted or sent to the client: a fresh copy, on the same account.
    const account = target.socialAccount;
    if (account.deletedAt || account.status !== "connected") {
      return reply.status(409).send({
        error: "account not connected",
        detail: `@${account.handle.replace(/^@/, "")} is not connected any more, so this cannot be re-uploaded. Reconnect it in Settings, then try again.`,
      });
    }
    const createdById = await actingUserId(request);
    if (!createdById) return reply.status(401).send({ error: "unknown user" });
    const when = new Date();
    const copy = await prisma.$transaction(async (tx) => {
      // Locks the original, so two clicks a second apart queue one copy, not two.
      await tx.$queryRaw`SELECT "id" FROM "PostTarget" WHERE "id" = ${target.id} FOR UPDATE`;
      const pending = await tx.postTarget.findFirst({
        where: { status: { in: ["scheduled", "publishing"] }, options: { path: ["reuploadOf"], equals: target.id } },
        select: { id: true },
      });
      if (pending) return null;
      const post = await tx.post.create({
        data: {
          clientId: target.post.clientId,
          mediaAssetId: target.post.mediaAssetId,
          ideaId: target.post.ideaId,
          createdById,
          status: "scheduled",
          targets: {
            create: {
              socialAccountId: target.socialAccountId,
              platform: target.platform,
              caption: target.caption,
              hashtags: target.hashtags,
              options: reuploadOptions(target.options, target.id) as never,
              scheduledAt: when,
              status: "scheduled",
            },
          },
        },
        include: { targets: true },
      });
      return post.targets[0]!;
    });
    if (!copy) {
      return reply.status(409).send({
        error: "already re-uploading",
        detail: "A re-upload of this post is already on its way. It is on the calendar now.",
      });
    }
    // As the schedule route queues: keyed on the new target, three tries.
    await publishQueue.enqueue(
      "publish",
      { targetId: copy.id },
      { key: copy.id, startAfter: when, retryLimit: 3, retryDelaySeconds: 30, retryBackoff: true },
    );
    return reply.status(201).send({ id: copy.id, postId: copy.postId, mode: "copied", scheduledAt: when.toISOString() });
  });

  /**
   * Remove one scheduled target (a single platform) and its delayed job.
   * Several targets share a post, so the post itself only goes when its
   * last target does.
   */
  app.delete<{ Params: { id: string } }>("/posts/targets/:id", async (request, reply) => {
    const target = await prisma.postTarget.findFirst({
      where: {
        id: request.params.id,
        post: { client: { agencyId: request.user.agencyId } },
      },
    });
    if (!target) return reply.status(404).send({ error: "target not found" });
    if (target.status === "posted" || target.status === "publishing") {
      return reply.status(409).send({ error: "already publishing or posted" });
    }

      await cancelByKey("publish", target.id);
    await prisma.postTarget.delete({ where: { id: target.id } });

    const left = await prisma.postTarget.count({ where: { postId: target.postId } });
    if (left === 0) {
      await prisma.post.delete({ where: { id: target.postId } });
    }
    return { ok: true, postRemoved: left === 0 };
  });

  /** Cancel a scheduled post (all targets still unpublished). */
  app.delete<{ Params: { id: string } }>("/posts/:id", async (request, reply) => {
    const post = await prisma.post.findFirst({
      where: {
        id: request.params.id,
        client: { agencyId: request.user.agencyId },
      },
      include: { targets: true },
    });
    if (!post) return reply.status(404).send({ error: "post not found" });
    if (post.targets.some((t) => t.status === "posted" || t.status === "publishing")) {
      return reply.status(409).send({ error: "post already publishing or posted" });
    }
    for (const target of post.targets) {
      await cancelByKey("publish", target.id);
    }
    await prisma.postTarget.deleteMany({ where: { postId: post.id } });
    await prisma.post.delete({ where: { id: post.id } });
    return { ok: true };
  });
}
