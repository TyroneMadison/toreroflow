import { autoImportAll, runAutoImport, syncAllClipPerf, syncClipPerf } from "./clips/collab";
import { driveAll } from "./drive";
import { refreshAllTrends, refreshClientTrends, refreshJudgeTuning } from "./clips/smart";
import path from "node:path";
import fs from "node:fs/promises";
import {
  carouselTargetSize,
  explainPublishFailure,
  defaultFormat,
  DRIVE_CHECK_MINUTES,
  instagramCopyKbps,
  instagramLongformFit,
  measuredDurationSec,
  QUOTA_DEFERRALS_MAX,
  quotaDeferralAt,
  youtubeShortsPublishBlock,
} from "@toreroflow/core";
import {
  getPrisma,
  Prisma,
  persistProviderPosts,
  rehomeTargets,
  reschedule,
  uploadPriority,
  scheduleCron,
  upsertExternalVideo,
  work,
} from "@toreroflow/db";
import { conformSlide, extractThumbnail, instagramCopy, linkedinFileProblems, probe, probeDuration, type CropRect } from "@toreroflow/media";
import { env } from "./env";
import { isolateVoice, processEditAsset, reframeAsset, renderProject } from "./edit";
import { runClipStage, type ClipQueueData } from "./clips/pipeline";
import { runAnalysis } from "./analyze";
import { extractKnowledgeFile } from "./knowledge";
import { generateInsight } from "./insights";
import { runSuperGenerate } from "./supergen";
import { runIdeaGifs } from "./ideagifsJob";
import { runResearch } from "./research";
import { sweepPostedSources, sweepPostedThumbnails } from "./retention";
import { syncAllBanks, syncBankConnection } from "./bank";
import { checkFilingReminders } from "./filing";
import { sendReminder } from "./reminder";
import { syncYouTubeAnalytics } from "./youtubeAnalytics";
import { syncDmStats } from "./dmStats";
import { runDmJob, syncAll as syncDms, syncZernioTikTok, type DmJob } from "./dm";
import { drainAutomations } from "./automations";
import { drainCommentReplies, pollCommentTriggers } from "./commentTriggers";
import { detectLinkedInUploads, snapshotLinkedInMetrics, syncLinkedInAnalytics, uploadIds } from "./linkedin";
import { installYouTubeMeter, rebindWaiting } from "@toreroflow/db";
import { aiTick, draftThread } from "./aiReplies";
import { landingEmailTick } from "./landingEmail";
import { sweepYouTubeEnrichment } from "./youtubeEnrich";
import { sweepThumbnailTests } from "./abThumbs";
import { confirmPublishing } from "./confirmPublish";
import { claimForPublish } from "./pauseGuard";
import { markYoutubeShortsOverLimit } from "./shortsLimit";

const prisma = getPrisma();
// L1: every YouTube Data API call this worker makes counts toward the daily quota meter.
installYouTubeMeter(prisma);

/**
 * Conform a carousel's slides to one geometry and make it ready.
 *
 * The route stored the originals untouched plus a crops.json holding the
 * builder's pan/zoom rects. Both platforms force every item in a set to the
 * first item's aspect ratio, so that ratio (from its crop when one was made,
 * from the file itself otherwise) decides the target size, and every slide is
 * cut to it: images become JPEGs (which also converts WebP into something
 * Instagram accepts), videos become H.264 at the same frame size.
 *
 * Originals and the crops file are deleted on success. They were only ever
 * inputs, and a carousel's storage story is its finished slides.
 */
async function processCarousel(assetId: string, clientId: string): Promise<void> {
  const dir = path.join(env.STORAGE_DIR, clientId, assetId);
  await prisma.mediaAsset.update({ where: { id: assetId }, data: { status: "processing" } });
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dir, "crops.json"), "utf8")) as {
      originals: string[];
      crops: Array<CropRect | null>;
    };

    const firstAbs = path.join(dir, raw.originals[0]!);
    const firstCrop = raw.crops[0] ?? null;
    let ratio: number;
    if (firstCrop) {
      ratio = firstCrop.width / firstCrop.height;
    } else {
      const meta = await probe(firstAbs);
      ratio = meta.width > 0 && meta.height > 0 ? meta.width / meta.height : 1;
    }
    const target = carouselTargetSize(ratio);

    const finalKeys: string[] = [];
    for (let i = 0; i < raw.originals.length; i++) {
      const original = raw.originals[i]!;
      const isVideo = /\.(mp4|mov)$/i.test(original);
      const outName = `slide-${i + 1}.${isVideo ? "mp4" : "jpg"}`;
      await conformSlide(
        path.join(dir, original),
        path.join(dir, outName),
        target,
        raw.crops[i] ?? null,
      );
      finalKeys.push(`${clientId}/${assetId}/${outName}`);
    }

    await prisma.mediaAsset.update({
      where: { id: assetId },
      data: { slideKeys: finalKeys, storageKey: finalKeys[0]!, status: "ready" },
    });

    // Inputs only: the finished slides are the carousel now.
    for (const original of raw.originals) {
      await fs.rm(path.join(dir, original), { force: true });
    }
    await fs.rm(path.join(dir, "crops.json"), { force: true });
    console.log(`[worker] carousel ${assetId} ready (${finalKeys.length} slides, ${target.width}x${target.height})`);
  } catch (error) {
    console.error(`[worker] carousel ${assetId} failed:`, error);
    await prisma.mediaAsset.update({ where: { id: assetId }, data: { status: "failed" } });
    throw error;
  }
}

async function processAsset(assetId: string): Promise<void> {
  const asset = await prisma.mediaAsset.findUnique({
    where: { id: assetId },
    include: { client: true },
  });
  if (!asset) return;
  if (asset.kind === "carousel") return processCarousel(asset.id, asset.clientId);

  const assetDir = path.join(env.STORAGE_DIR, asset.clientId, asset.id);
  const sourcePath = path.join(env.STORAGE_DIR, asset.storageKey);
  await prisma.mediaAsset.update({
    where: { id: asset.id },
    data: { status: "processing" },
  });

  try {
    // 1. Probe. Shape and duration pick the starting format (short-form
    // unless landscape and long), never overriding one already set.
    const meta = await probe(sourcePath);
    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: {
        durationSec: meta.durationSec,
        width: meta.width,
        height: meta.height,
        ...(asset.format === null
          ? { format: defaultFormat(meta) }
          : {}),
      },
    });

    // 2. Thumbnail from the source video itself.
    // The video is never re-encoded: it publishes exactly as exported, so
    // there is no reframe and no burned-in captions.
    //
    // Transcription used to sit between these two, on every upload. It is free
    // and local, which is why it was allowed to, but free is not the same as
    // fast: it is the longest part of the job by far, and it held a video at
    // "processing" for as long as it took while the operator waited to do
    // anything with a file that was already safely stored. Most uploads never
    // needed it. The "Generate caption and title" button already transcribes a
    // video that has no transcript, so the words are made when something
    // actually wants to read them.
    const thumbAt = Math.min(1, (meta.durationSec || 1) * 0.25);
    await extractThumbnail(sourcePath, path.join(assetDir, "thumb.jpg"), thumbAt);

    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: { status: "ready" },
    });
    console.log(`[worker] asset ${asset.id} ready (${Math.round(meta.durationSec)}s)`);
  } catch (error) {
    console.error(`[worker] asset ${asset.id} failed:`, error);
    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: { status: "failed" },
    });
    throw error;
  }
}

/* ---- publish pipeline (spec Section 10) ---- */

import {
  botZernioKey,
  buildPostExtras,
  combinePostParts,
  DryRunPublisher,
  YouTubeProvider,
  ZernioProvider,
} from "@toreroflow/publishers";
import type { Platform } from "@toreroflow/core";

const zernio =
  env.PUBLISH_PROVIDER === "zernio" && env.PUBLISH_PROVIDER_API_KEY
    ? new ZernioProvider(env.PUBLISH_PROVIDER_API_KEY)
    : null;
const youtube = env.YOUTUBE_API_KEY ? new YouTubeProvider(env.YOUTUBE_API_KEY) : null;

/**
 * The client a post goes out through: the bot's own key (ZERNIO_API_KEY_POLLY
 * for Polly's posts) when one is set, the agency key otherwise. Media uploads
 * and status reads stay on the agency key, which sees every profile.
 */
function posterFor(bot: string | undefined): ZernioProvider | null {
  const key = botZernioKey(bot, process.env);
  return key ? new ZernioProvider(key) : zernio;
}

/**
 * Refresh lifetime YouTube catalogues for every connected channel.
 *
 * The provider only reports a recent window, so all-time view counts have
 * to come from YouTube itself and drift as videos keep accumulating views.
 * Upserts keep this idempotent; one bad channel never stops the rest.
 */
async function refreshYouTubeCatalogues(): Promise<void> {
  if (!youtube) return;
  const accounts = await prisma.socialAccount.findMany({
    where: { deletedAt: null, platform: "youtube", client: { deletedAt: null } },
    select: { id: true, handle: true },
  });
  if (!accounts.length) return;

  let total = 0;
  for (const account of accounts) {
    try {
      const { videos } = await youtube.allVideosForChannel(account.handle);
      for (const v of videos) {
        await upsertExternalVideo(prisma, {
          socialAccountId: account.id,
          platform: "youtube",
          platformVideoId: v.platformVideoId,
          title: v.title,
          thumbnailUrl: v.thumbnailUrl,
          url: v.url,
          publishedAt: new Date(v.publishedAt),
          views: v.views,
          likes: v.likes,
          comments: v.comments,
          durationSec: v.durationSec,
          source: "youtube",
        });
      }
      total += videos.length;
    } catch (error) {
      console.error(`[worker] youtube refresh failed for @${account.handle}:`, error);
    }
  }
  console.log(`[worker] youtube lifetime refresh: ${total} videos across ${accounts.length} channels`);
}

/** Zernio media URLs are reusable for 7 days; cache per asset per process. */
const mediaUrlCache = new Map<string, string>();

async function zernioMediaUrl(assetId: string, filePath: string): Promise<string> {
  // assetId is a cache key: the Instagram copy passes its own.
  const cached = mediaUrlCache.get(assetId);
  if (cached) return cached;
  // A .mov is QuickTime; declared as mp4 the platform can refuse the bytes.
  const contentType = /\.mov$/i.test(filePath) ? "video/quicktime" : "video/mp4";
  const { uploadUrl, publicUrl } = await zernio!.presignMedia(path.basename(filePath), contentType);
  const body = await fs.readFile(filePath);
  await zernio!.uploadMedia(uploadUrl, body, contentType);
  mediaUrlCache.set(assetId, publicUrl);
  return publicUrl;
}

/**
 * Covers are re-uploaded on every publish on purpose: a re-picked frame
 * overwrites the same file path, so any cache keyed on the path would
 * silently post the old image.
 */
/** Presign and upload one carousel slide, image or video, typed by extension. */
async function zernioSlideUrl(key: string): Promise<string> {
  const contentType = /\.(mp4|mov)$/i.test(key)
    ? "video/mp4"
    : key.endsWith(".png")
      ? "image/png"
      : "image/jpeg";
  const filePath = path.join(env.STORAGE_DIR, key);
  const { uploadUrl, publicUrl } = await zernio!.presignMedia(path.basename(key), contentType);
  const body = await fs.readFile(filePath);
  await zernio!.uploadMedia(uploadUrl, body, contentType);
  return publicUrl;
}

async function zernioImageUrl(coverKey: string): Promise<string> {
  const contentType = coverKey.endsWith(".png") ? "image/png" : "image/jpeg";
  const filePath = path.join(env.STORAGE_DIR, coverKey);
  const { uploadUrl, publicUrl } = await zernio!.presignMedia(
    path.basename(coverKey),
    contentType,
  );
  const body = await fs.readFile(filePath);
  await zernio!.uploadMedia(uploadUrl, body, contentType);
  return publicUrl;
}

/**
 * The file a long-form Instagram reel publishes: the original when it fits,
 * otherwise an Instagram copy (under 300MB, at most 1920 wide, or a centre
 * 9:16 crop) made once beside the source and reused.
 *
 * Queued at schedule time on its own "igcopy" queue so publish finds it
 * ready; made here inline when it is not, rather than failing the slot.
 */
async function instagramFile(
  asset: {
    id: string;
    clientId: string;
    storageKey: string;
    durationSec: number | null;
    width: number | null;
    height: number | null;
  },
  crop916: boolean,
): Promise<{ filePath: string; cacheKey: string }> {
  const src = path.join(env.STORAGE_DIR, asset.storageKey);
  const bytes = (await fs.stat(src)).size;
  const fit = instagramLongformFit({ ...asset, bytes, crop916 });
  if (!fit.needsCopy) return { filePath: src, cacheKey: asset.id };
  const mode = crop916 && !fit.is916 ? "crop916" : "fit";
  const out = path.join(env.STORAGE_DIR, asset.clientId, asset.id, `ig-${mode}.mp4`);
  const exists = await fs.access(out).then(
    () => true,
    () => false,
  );
  if (!exists) {
    const duration = asset.durationSec ?? (await probe(src)).durationSec;
    await instagramCopy(src, out, { crop916: mode === "crop916", videoKbps: instagramCopyKbps(duration) });
    console.log(`[worker] instagram copy ${mode} made for asset ${asset.id}`);
  }
  return { filePath: out, cacheKey: `${asset.id}:ig-${mode}` };
}

const PUBLISH_ATTEMPTS = 3;

async function publishTarget(targetId: string, attemptsMade: number): Promise<void> {
  const target = await prisma.postTarget.findUnique({
    where: { id: targetId },
    include: {
      socialAccount: true,
      post: { include: { mediaAsset: true, client: true } },
    },
  });
  if (!target) return;
  // Idempotency: reschedules replace the job; stale fires must not double post.
  if (target.status !== "scheduled") return;
  if (target.scheduledAt && target.scheduledAt.getTime() - Date.now() > 60_000) return;
  // Paused brand: held as scheduled, untouched. Resuming re-queues it.
  if (target.post.client.pausedAt) {
    console.log(`[worker] target ${target.id} held: ${target.post.client.name} uploads are paused`);
    return;
  }
  /*
   * A removed account is never posted to. Its replacement, when there is one,
   * takes the post over (normally already done when the account changed; this
   * catches anything that slipped past). With none, the post fails now,
   * plainly, rather than three retries against a removed account.
   */
  if (target.socialAccount.deletedAt) {
    await rehomeTargets(prisma, target.post.clientId);
    const after = await prisma.postTarget.findUnique({ where: { id: target.id }, select: { socialAccountId: true } });
    // Moved: run once more on the new account. It cannot loop, since it now points at a live one.
    if (after && after.socialAccountId !== target.socialAccountId) return publishTarget(targetId, attemptsMade);
    await prisma.postTarget.updateMany({
      where: { id: target.id, status: "scheduled" },
      data: {
        status: "failed",
        error: target.socialAccount.providerAccountId
          ? `@${target.socialAccount.handle} was removed from this brand, so this was not posted. Connect its replacement and reschedule, or remove this post.`
          : `@${target.socialAccount.handle} was removed from this brand, so this was not posted. Schedule it again on another account, or remove this post.`,
      },
    });
    console.log(`[worker] target ${target.id} not posted: its account was removed`);
    return;
  }

  /*
   * Claimed only if still scheduled and the brand still not paused. A
   * long-form "Both" post publishes its partner target in the same request,
   * and the partner's own job must then find nothing to do rather than post
   * the video a second time.
   */
  if (!(await claimForPublish(prisma, target.id))) return;

  /** Partner targets published inside this target's request, if any. */
  const partnerIds: string[] = [];

  try {
    const assetForLimit = target.post.mediaAsset;
    /*
     * YouTube Shorts hard stop, before any upload or provider call.
     *
     * A scheduled Short over 3:00 is skipped and marked failed. It is not
     * retried: the file will not get shorter between attempts. Long-form
     * YouTube and every other platform pass through. Duration is ffprobe on
     * the file when it is still on disk, otherwise the stored measurement.
     */
    if (assetForLimit && target.platform === "youtube") {
      const probed =
        assetForLimit.kind === "video" && !assetForLimit.sourceDeletedAt && assetForLimit.storageKey
          ? await probeDuration(path.join(env.STORAGE_DIR, assetForLimit.storageKey))
          : null;
      const durationSec = measuredDurationSec(probed, assetForLimit.durationSec);
      const shortsBlock = youtubeShortsPublishBlock({
        platform: target.platform,
        format: assetForLimit.format,
        kind: assetForLimit.kind,
        durationSec,
      });
      if (shortsBlock) {
        await markYoutubeShortsOverLimit(prisma, { id: target.id, postId: target.postId });
        console.log(`[worker] target ${target.id} skipped: ${shortsBlock} (${durationSec ?? "unknown"}s)`);
        return;
      }
    }

    /*
     * LinkedIn preflight (L3, item 26), before any upload or Zernio call: the
     * file's container, codecs, size, length, frame size, shape and frame
     * rate. A file LinkedIn would refuse fails now, in words, and is not
     * retried: it will not change between attempts. The schedule route ran the
     * same check; this covers a file replaced since.
     */
    if (assetForLimit && target.platform === "linkedin" && assetForLimit.kind === "video" && !assetForLimit.sourceDeletedAt && assetForLimit.storageKey) {
      const problems = await linkedinFileProblems(path.join(env.STORAGE_DIR, assetForLimit.storageKey));
      if (problems.length) {
        await prisma.postTarget.update({ where: { id: target.id }, data: { status: "failed", error: `Not sent to LinkedIn: ${problems.join(" ")}`.slice(0, 500) } });
        await prisma.post.update({ where: { id: target.postId }, data: { status: "failed" } });
        console.log(`[worker] target ${target.id} not sent to LinkedIn: ${problems.join(" ")}`);
        return;
      }
    }

    const caption = [
      target.caption ?? "",
      target.hashtags.map((h) => `#${h.replace(/^#/, "")}`).join(" "),
    ]
      .filter(Boolean)
      .join("\n\n");

    const asset = target.post.mediaAsset;
    const targetOptions =
      (target.options as {
        instagram?: import("@toreroflow/publishers").InstagramScheduleOptions;
        youtube?: import("@toreroflow/publishers").YouTubeScheduleOptions;
        tiktok?: import("@toreroflow/publishers").TikTokScheduleOptions;
        youtubeTitle?: string;
        tiktokTitle?: string;
        /** Set by the fallback after Instagram refused this as a reel. */
        instagramFeedPost?: boolean;
        /** Long-form "Both": publish with the sibling targets in one provider post. */
        combined?: boolean;
        /** The named bot that scheduled it, for its own Zernio key. */
        bot?: string;
      } | null) ?? {};

    let remotePostId: string;
    let remoteUrl: string | undefined;
    let linkedinIds: ReturnType<typeof uploadIds> = null;

    /*
     * A reminder account never reaches a provider: the client gets the video
     * and the words, and the tap is theirs. Terminal status is "reminded",
     * not "posted", because the app only knows the package was delivered.
     */
    if (target.socialAccount.tokensEncrypted === "reminder") {
      const toEmail = target.post.client.contactEmail;
      if (!toEmail) throw new Error("this client has no contact email for reminders");
      await sendReminder({
        toEmail,
        clientName: target.post.client.name,
        platform: target.platform,
        handle: target.socialAccount.handle,
        videoName: asset?.originalName ?? "your video",
        caption,
        storageKey: asset?.sourceDeletedAt ? null : (asset?.storageKey ?? null),
        scheduledAt: target.scheduledAt,
      });
      await prisma.postTarget.update({
        where: { id: target.id },
        data: { status: "reminded", publishedAt: new Date() },
      });
      console.log(`[worker] reminder sent for target ${target.id} to ${toEmail}`);
      return;
    }

    const viaZernio =
      zernio && target.socialAccount.tokensEncrypted === "provider:zernio";
    if (viaZernio) {
      // Always the original upload; the app no longer produces re-encodes.
      const fileKey = asset?.storageKey;
      if (!fileKey) throw new Error("no media file for post");

      /*
       * A carousel is a set of images, not a video, so it takes a different
       * road to the provider: every slide is uploaded in order, because the
       * first one decides the aspect ratio of the whole post and the rest
       * follow it.
       *
       * Uploaded fresh each publish rather than cached by key, for the same
       * reason covers are: a re-picked image overwrites the same path, and a
       * path-keyed cache would post the old one.
       */
      const slideKeys = Array.isArray(asset?.slideKeys) ? (asset.slideKeys as string[]) : [];
      const isCarousel = asset?.kind === "carousel" && slideKeys.length > 0;
      // Each slide carries its own type: a video slide declared an image is
      // refused by the platform at publish, hours after the operator left.
      const slideItems = isCarousel
        ? await Promise.all(
            slideKeys.map(async (key) => ({
              url: await zernioSlideUrl(key),
              type: /\.(mp4|mov)$/i.test(key) ? ("video" as const) : ("image" as const),
            })),
          )
        : undefined;

      /** The video a platform publishes: an Instagram copy for long-form reels when needed. */
      const videoUrlFor = async (platform: string, opts: typeof targetOptions): Promise<string> => {
        if (platform === "instagram" && opts.instagram?.longform) {
          const f = await instagramFile(asset!, opts.instagram.crop916 === true);
          return zernioMediaUrl(f.cacheKey, f.filePath);
        }
        return zernioMediaUrl(asset!.id, path.join(env.STORAGE_DIR, fileKey));
      };
      const mediaUrl = isCarousel ? undefined : await videoUrlFor(target.platform, targetOptions);
      const coverUrl = asset?.coverKey ? await zernioImageUrl(asset.coverKey) : null;
      const extrasFor = (platform: string, opts: typeof targetOptions, words: string) =>
        buildPostExtras({
          platform: platform as Platform,
          format: asset?.format ?? null,
          durationSec: asset?.durationSec ?? null,
          instagramFeedPost: opts.instagramFeedPost === true,
          coverUrl,
          coverOffsetMs: asset?.coverOffsetMs ?? null,
          carousel: isCarousel,
          caption: words,
          instagram: opts.instagram ?? null,
          youtube: opts.youtube ?? null,
          tiktok: opts.tiktok ?? null,
          youtubeTitle: opts.youtubeTitle ?? null,
          tiktokTitle: opts.tiktokTitle ?? null,
        });
      const extras = extrasFor(target.platform, targetOptions, caption);

      /*
       * Long-form "Both": the sibling targets still waiting go out in this
       * same provider post, YouTube and Instagram in one request, each with
       * its own words and video. Each is claimed only if still scheduled, so
       * a sibling already published (or retried alone after the Instagram
       * fallback) is never sent twice.
       */
      let combinedId: string | null = null;
      if (targetOptions.combined && mediaUrl) {
        const siblings = await prisma.postTarget.findMany({
          where: { postId: target.postId, id: { not: target.id }, status: "scheduled" },
          include: { socialAccount: true },
        });
        for (const s of siblings) {
          const opts = (s.options as typeof targetOptions | null) ?? {};
          if (!opts.combined || s.socialAccount.tokensEncrypted !== "provider:zernio") continue;
          if (s.scheduledAt && s.scheduledAt.getTime() - Date.now() > 60_000) continue;
          const got = await prisma.postTarget.updateMany({
            where: { id: s.id, status: "scheduled" },
            data: { status: "publishing" },
          });
          if (got.count) partnerIds.push(s.id);
        }
        if (partnerIds.length) {
          const parts = [
            {
              platform: target.platform as Platform,
              accountId: target.socialAccount.providerAccountId ?? "",
              caption,
              mediaUrl,
              extras,
            },
          ];
          for (const s of siblings.filter((x) => partnerIds.includes(x.id))) {
            const opts = (s.options as typeof targetOptions | null) ?? {};
            const words = [s.caption ?? "", s.hashtags.map((h) => `#${h.replace(/^#/, "")}`).join(" ")]
              .filter(Boolean)
              .join("\n\n");
            parts.push({
              platform: s.platform as Platform,
              accountId: s.socialAccount.providerAccountId ?? "",
              caption: words,
              mediaUrl: await videoUrlFor(s.platform, opts),
              extras: extrasFor(s.platform, opts, words),
            });
          }
          const result = await posterFor(targetOptions.bot)!.createPost({ ...combinePostParts(parts), publishNow: true });
          for (const r of result.platformResults ?? []) {
            if (r.status === "failed") {
              console.warn(`[worker] post ${target.postId} ${r.platform} failed inline: ${r.error}`);
            }
          }
          await prisma.postTarget.updateMany({
            where: { id: { in: partnerIds } },
            data: { remotePostId: result.remotePostId, error: null },
          });
          combinedId = result.remotePostId;
        }
      }

      if (combinedId) {
        remotePostId = combinedId;
      } else {
        const result = await posterFor(targetOptions.bot)!.createPost({
          // A TikTok photo post reads content as its title; the builder moves
          // the caption into tiktokSettings.description and says so here.
          content: extras.contentOverride ?? caption,
          mediaUrl,
          slideItems,
          mediaThumbnail: extras.mediaThumbnail,
          targets: [
            {
              platform: target.platform as Platform,
              accountId: target.socialAccount.providerAccountId ?? "",
              platformSpecificData: extras.platformSpecificData,
            },
          ],
          tiktokSettings: extras.tiktokSettings,
          publishNow: true,
        });
        remotePostId = result.remotePostId;
        // LinkedIn's urn and link straight from the upload's answer (L3, item 21).
        if (target.platform === "linkedin") linkedinIds = uploadIds(result.platforms, target.socialAccount.providerAccountId);
      }
    } else if (env.PUBLISH_PROVIDER !== "dryrun") {
      /*
       * A configured provider this target cannot reach is a broken account,
       * not a dry run.
       *
       * The dry-run branch below is honest on a dev box: nothing was ever
       * going to reach a platform, so returning at once and calling it posted
       * costs nothing. On a server configured to publish for real, the same
       * silence is a lie. An account reconnected in Settings leaves a new row
       * behind it, the posts already scheduled keep pointing at the old one,
       * and that row no longer carries the "provider:zernio" tag. Three of a
       * client's videos went to a log file while the calendar showed Posted
       * with a green tick, and ten more were queued behind them. Nothing could
       * have surfaced it: a dry run writes no error and no remote url, and
       * confirmPublishing never inspects it because it was never left in
       * "publishing".
       *
       * So when a real provider is configured, a target that cannot reach it
       * fails loudly and names which half is wrong.
       */
      throw new Error(
        zernio
          ? `this account is not connected through ${env.PUBLISH_PROVIDER} (it is tagged ` +
            `"${target.socialAccount.tokensEncrypted ?? "nothing"}"), so nothing was published. ` +
            `Reconnect ${target.socialAccount.handle} in Settings, then reschedule this post.`
          : `PUBLISH_PROVIDER is "${env.PUBLISH_PROVIDER}" but no provider API key is set, so ` +
            `nothing was published. Set PUBLISH_PROVIDER_API_KEY on the server and restart the worker.`,
      );
    } else {
      // Dry-run accounts (and dev without a provider key) log instead of post.
      const publisher = new DryRunPublisher(target.platform as Platform);
      const drySlides = Array.isArray(asset?.slideKeys) ? (asset.slideKeys as string[]) : [];
      const extras = buildPostExtras({
        platform: target.platform as Platform,
        format: asset?.format ?? null,
        durationSec: asset?.durationSec ?? null,
        instagramFeedPost: targetOptions.instagramFeedPost === true,
        coverUrl: asset?.coverKey ? `/files/${asset.coverKey}` : null,
        coverOffsetMs: asset?.coverOffsetMs ?? null,
        carousel: asset?.kind === "carousel" && drySlides.length > 0,
        caption,
        instagram: targetOptions.instagram ?? null,
        youtube: targetOptions.youtube ?? null,
        tiktok: targetOptions.tiktok ?? null,
        youtubeTitle: targetOptions.youtubeTitle ?? null,
        tiktokTitle: targetOptions.tiktokTitle ?? null,
      });
      const result = await publisher.publish({
        account: {
          id: target.socialAccount.id,
          platform: target.platform as Platform,
          handle: target.socialAccount.handle,
        },
        videoUrl: asset?.storageKey ?? "",
        caption,
        hashtags: target.hashtags,
        extras,
      });
      remotePostId = result.remotePostId;
      remoteUrl = result.remoteUrl;
    }

    /*
     * Accepted is not published.
     *
     * This used to write "posted" the moment the provider returned an id,
     * which is only ever a receipt for the request. The platform publishes
     * afterwards and can refuse: a client's 106 second Reel was accepted twice,
     * failed inside the provider both times, and the calendar read Posted with
     * a green tick and a padlock for three days while the video was on no
     * account anywhere.
     *
     * So a provider post stays "publishing" until reconcilePublishing hears
     * back from the platform. The calendar already draws that state, pulsing,
     * which is the honest picture: it IS in flight. A dry-run publish has no
     * provider to ask and is done when it returns.
     */
    const confirmed = !viaZernio;
    await prisma.postTarget.update({
      where: { id: target.id },
      data: {
        status: confirmed ? "posted" : "publishing",
        remotePostId,
        remoteUrl: linkedinIds?.remoteUrl ?? remoteUrl,
        ...(linkedinIds ? { platformPostId: linkedinIds.platformPostId } : {}),
        ...(confirmed ? { publishedAt: new Date() } : {}),
        error: null,
      },
    });
    if (confirmed) {
      const siblings = await prisma.postTarget.findMany({
        where: { postId: target.postId },
      });
      if (siblings.every((s) => s.status === "posted")) {
        await prisma.post.update({
          where: { id: target.postId },
          data: { status: "posted" },
        });
      }
    }
    console.log(
      `[worker] target ${target.id} ${confirmed ? "posted" : "accepted, awaiting the platform"} (${target.platform})`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    /*
     * The same quota deferral confirmPublishing does, for the case where the
     * provider refuses on the call rather than accepting and failing later.
     *
     * Repeated here rather than left to one path because a cap that can arrive
     * two ways and is only handled on one is the same bug with a narrower
     * entrance. The normal retry ladder is exactly wrong for it: three tries
     * thirty seconds apart against a cap that resets at midnight just spends
     * three failures to learn what the first one said.
     */
    if (target.platform === "tiktok" && explainPublishFailure(message).tiktokDailyCap) {
      const opts = (target.options as Record<string, unknown> | null) ?? {};
      const deferrals = typeof opts.quotaDeferrals === "number" ? opts.quotaDeferrals : 0;
      if (deferrals < QUOTA_DEFERRALS_MAX) {
        const when = quotaDeferralAt(new Date(), target.id);
        const attempt = deferrals + 1;
        await prisma.postTarget.update({
          where: { id: target.id },
          data: {
            status: "scheduled",
            scheduledAt: when,
            error:
              `TikTok's shared daily cap was full, which is the publishing tool's limit ` +
              `rather than this account's. Moved to ${when.toISOString().slice(0, 16).replace("T", " ")} UTC, ` +
              `just after the cap resets (attempt ${attempt} of ${QUOTA_DEFERRALS_MAX}).`,
            options: { ...opts, quotaDeferrals: attempt } as never,
          },
        });
        await reschedule("publish", { targetId: target.id }, target.id, when);
        console.log(
          `[worker] target ${target.id} hit TikTok's shared cap on publish; deferred to ${when.toISOString()} (${attempt}/${QUOTA_DEFERRALS_MAX})`,
        );
        return; // deliberately not rethrown: this is queued, not failed
      }
    }

    const finalAttempt = attemptsMade + 1 >= PUBLISH_ATTEMPTS;
    await prisma.postTarget.update({
      where: { id: target.id },
      data: {
        status: finalAttempt ? "failed" : "scheduled",
        error: message.slice(0, 500),
      },
    });
    // Partners claimed for a combined post that never went out share its fate:
    // back to scheduled for this job's retry to pick up, or failed with it.
    if (partnerIds.length) {
      await prisma.postTarget.updateMany({
        where: { id: { in: partnerIds }, status: "publishing", remotePostId: null },
        data: { status: finalAttempt ? "failed" : "scheduled", error: message.slice(0, 500) },
      });
    }
    if (finalAttempt) {
      await prisma.post.update({
        where: { id: target.postId },
        data: { status: "failed" },
      });
    }
    console.error(`[worker] target ${target.id} attempt ${attemptsMade + 1} failed: ${message}`);
    throw error; // throwing is what marks it failed and triggers the retry
  }
}

/* ---- daily analytics ingestion (spec Section 5 step 4) ---- */

/** First numeric value among several possible provider field names. */
/** A platform's post link without the tracking query TikTok appends. */
function postUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("http")) return null;
  try {
    const u = new URL(raw);
    return u.hostname.endsWith("tiktok.com") ? `${u.origin}${u.pathname}` : raw;
  } catch {
    return null;
  }
}

function metric(item: Record<string, unknown>, ...names: string[]): number | null {
  for (const n of names) {
    const v = item[n];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

interface DayBucket {
  views: number;
  reach: number;
  likes: number;
  comments: number;
  shares: number;
  posts: number;
  watchSum: number;
  watchCount: number;
}

/**
 * Zernio's /analytics returns posts (including pre-existing platform content)
 * with per-platform entries carrying accountId, metrics, and publish dates.
 * We attribute each post's metrics to its publish day, giving instant
 * backfilled history the moment an account connects.
 * The pull is the full windowed history, and every post lands in the external
 * store before the 200-day horizon trims anything.
 */
async function ingestAnalytics(): Promise<void> {
  if (!zernio) return;
  const accounts = await prisma.socialAccount.findMany({
    where: {
      deletedAt: null,
      status: "connected",
      tokensEncrypted: "provider:zernio",
    },
  });
  if (!accounts.length) {
    console.log("[worker] analytics: no provider-connected accounts yet");
    return;
  }

  let posts: Array<Record<string, unknown>> = [];
  let remoteAccounts: Awaited<ReturnType<typeof zernio.listAccounts>> = [];
  try {
    [posts, remoteAccounts] = await Promise.all([
      zernio.analyticsHistory(),
      zernio.listAccounts(),
    ]);
  } catch (error) {
    console.error("[worker] analytics pull failed:", error);
    return;
  }

  // The rolling store: every provider post persists before the horizon
  // trim below, so all-time boards outlive Zernio's one-year window. The
  // 200-day horizon only concerns MetricSnapshot day-bucketing.
  const byProviderId = new Map(
    accounts
      .filter((a) => a.providerAccountId)
      .map((a) => [
        a.providerAccountId as string,
        { socialAccountId: a.id, platform: a.platform },
      ]),
  );
  try {
    const written = await persistProviderPosts(prisma, posts, byProviderId);
    console.log(`[worker] provider history persisted: ${written} rows`);
  } catch (error) {
    console.error("[worker] provider history persist failed:", error);
  }

  const horizon = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
  const byAccount = new Map<string, Map<string, DayBucket>>();
  const postEntries: Array<{
    accountId: string;
    postId: string;
    m: Record<string, unknown>;
    url: string | null;
  }> = [];

  for (const post of posts) {
    const publishedAt = new Date(String(post.publishedAt ?? post.scheduledFor ?? ""));
    if (Number.isNaN(publishedAt.getTime())) continue;
    // The horizon bounds the day buckets only. A post the app published keeps
    // getting its view count however old it is, or results since joining
    // would quietly stop counting a long-standing client's early posts.
    const inHorizon = publishedAt >= horizon;
    const platforms = Array.isArray(post.platforms) ? post.platforms : [];
    for (const entry of platforms as Array<Record<string, unknown>>) {
      const accountId = typeof entry.accountId === "string" ? entry.accountId : null;
      const m = (entry.analytics ?? post.analytics) as Record<string, unknown> | undefined;
      if (!accountId || !m) continue;

      /*
       * The id a post was created under is latePostId. Analytics hands every
       * post back as its own record with a fresh _id, so keying on _id never
       * matched one of our posts and the per-post capture below wrote nothing.
       * _id stays as the fallback for posts made before the field existed.
       */
      const postId = post.latePostId ?? post._id ?? post.id;
      if (typeof postId === "string") {
        postEntries.push({ accountId, postId, m, url: postUrl(entry.platformPostUrl) });
      }
      if (!inHorizon) continue;

      const dayKey = publishedAt.toISOString().slice(0, 10);
      let days = byAccount.get(accountId);
      if (!days) {
        days = new Map();
        byAccount.set(accountId, days);
      }
      let bucket = days.get(dayKey);
      if (!bucket) {
        bucket = { views: 0, reach: 0, likes: 0, comments: 0, shares: 0, posts: 0, watchSum: 0, watchCount: 0 };
        days.set(dayKey, bucket);
      }
      bucket.views += metric(m, "views", "impressions", "plays") ?? 0;
      bucket.reach += metric(m, "reach", "uniqueViews") ?? 0;
      bucket.likes += metric(m, "likes", "likeCount") ?? 0;
      bucket.comments += metric(m, "comments", "commentCount") ?? 0;
      bucket.shares += metric(m, "shares", "shareCount") ?? 0;
      bucket.posts += 1;
      // igReelsAvgWatchTime is reported in milliseconds; the others in seconds.
      const watchMs = metric(m, "igReelsAvgWatchTime");
      const watchSec =
        watchMs && watchMs > 0
          ? watchMs / 1000
          : metric(m, "avgWatchTime", "averageViewDuration");
      if (watchSec && watchSec > 0) {
        bucket.watchSum += watchSec;
        bucket.watchCount += 1;
      }
    }
  }

  const todayKey = new Date().toISOString().slice(0, 10);

  for (const account of accounts) {
    if (!account.providerAccountId) continue;
    const days = byAccount.get(account.providerAccountId) ?? new Map<string, DayBucket>();

    // Refresh followers, avatar, and display name from the accounts list.
    const remote = remoteAccounts.find((r) => r._id === account.providerAccountId);
    if (remote) {
      const profileData = remote.metadata?.profileData;
      await prisma.socialAccount.update({
        where: { id: account.id },
        data: {
          avatarUrl: profileData?.profilePicture ?? account.avatarUrl,
          displayName:
            remote.displayName ?? profileData?.displayName ?? account.displayName,
        },
      });
    }

    for (const [dayKey, bucket] of days) {
      const capturedAt = new Date(`${dayKey}T12:00:00.000Z`);
      const dayStart = new Date(`${dayKey}T00:00:00.000Z`);
      const dayEnd = new Date(`${dayKey}T23:59:59.999Z`);
      const engagementRate =
        bucket.views > 0 ? ((bucket.likes + bucket.comments) / bucket.views) * 100 : null;
      const avgWatchSec = bucket.watchCount ? bucket.watchSum / bucket.watchCount : null;
      const followers =
        dayKey === todayKey && typeof remote?.followersCount === "number"
          ? remote.followersCount
          : undefined;
      const data = {
        views: bucket.views,
        reach: bucket.reach,
        engagementRate,
        avgWatchSec,
        ...(followers !== undefined ? { followers } : {}),
        raw: {
          likes: bucket.likes,
          comments: bucket.comments,
          shares: bucket.shares,
          posts: bucket.posts,
        } as unknown as Prisma.InputJsonValue,
      };
      const existing = await prisma.metricSnapshot.findFirst({
        where: {
          socialAccountId: account.id,
          capturedAt: { gte: dayStart, lte: dayEnd },
        },
      });
      if (existing) {
        await prisma.metricSnapshot.update({ where: { id: existing.id }, data });
      } else {
        await prisma.metricSnapshot.create({
          data: { socialAccountId: account.id, capturedAt, ...data },
        });
      }
    }

    // Today's followers even when no content was published today.
    if (!days.has(todayKey) && typeof remote?.followersCount === "number") {
      const dayStart = new Date();
      dayStart.setHours(0, 0, 0, 0);
      const existing = await prisma.metricSnapshot.findFirst({
        where: { socialAccountId: account.id, capturedAt: { gte: dayStart } },
      });
      if (existing) {
        await prisma.metricSnapshot.update({
          where: { id: existing.id },
          data: { followers: remote.followersCount },
        });
      } else {
        await prisma.metricSnapshot.create({
          data: {
            socialAccountId: account.id,
            capturedAt: new Date(),
            followers: remote.followersCount,
          },
        });
      }
    }

  }

  /*
   * Per-post metrics for everything the app published.
   *
   * Matched on the provider account and our own post id, not through the
   * active account rows: disconnecting and reconnecting an account makes a
   * new row, and the posts published before that still point at the old one.
   * One row per post per UTC day, because this runs on boot, at 04:00 and on
   * every report update, and a row per run would grow without end.
   */
  const entryByKey = new Map(postEntries.map((e) => [`${e.accountId}|${e.postId}`, e]));
  const published = await prisma.postTarget.findMany({
    // LinkedIn's per-post numbers come from syncLinkedInAnalytics (J2), not this pull.
    where: { status: "posted", remotePostId: { not: null }, platform: { not: "linkedin" } },
    select: {
      id: true,
      remotePostId: true,
      remoteUrl: true,
      socialAccount: { select: { providerAccountId: true } },
    },
  });
  const todayStart = new Date(`${todayKey}T00:00:00.000Z`);
  for (const target of published) {
    const entry = entryByKey.get(`${target.socialAccount.providerAccountId}|${target.remotePostId}`);
    if (!entry) continue;
    // TikTok confirms before its link exists, so the link arrives here.
    if (!target.remoteUrl && entry.url) {
      await prisma.postTarget.update({ where: { id: target.id }, data: { remoteUrl: entry.url } });
    }
    const data = {
      views: metric(entry.m, "views", "impressions", "plays"),
      likes: metric(entry.m, "likes", "likeCount"),
      comments: metric(entry.m, "comments", "commentCount"),
      shares: metric(entry.m, "shares", "shareCount"),
      saves: metric(entry.m, "saves", "saveCount"),
    };
    const today = await prisma.postMetric.findFirst({
      where: { postTargetId: target.id, capturedAt: { gte: todayStart } },
      select: { id: true },
    });
    if (today) {
      await prisma.postMetric.update({ where: { id: today.id }, data: { ...data, capturedAt: new Date() } });
    } else {
      await prisma.postMetric.create({ data: { postTargetId: target.id, capturedAt: new Date(), ...data } });
    }
  }
  console.log(
    `[worker] analytics ingested: ${accounts.length} accounts, ${posts.length} posts scanned`,
  );
}

void work<{ assetId: string }>("media", { concurrency: 1 }, async ({ assetId }) => {
  await processAsset(assetId);
});

// The Instagram copy of a long-form video, made at schedule time so the
// publish slot finds it ready. Its own queue: a 15 minute encode must not
// hold up new uploads on "media".
void work<{ assetId: string; crop916?: boolean }>("igcopy", { concurrency: 1 }, async ({ assetId, crop916 }) => {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: assetId } });
  if (!asset || asset.sourceDeletedAt) return;
  await instagramFile(asset, crop916 === true);
});

// retryCount is what attemptsMade used to be: how many times this job has
// already failed, 0 on the first run. publishTarget decides from it whether a
// failure is the last one and the post is marked failed for good.
void work<{ targetId: string }>(
  "publish",
  { concurrency: 2 },
  async ({ targetId }, { retryCount }) => {
    await publishTarget(targetId, retryCount);
  },
);

// One at a time: these are model calls plus a headless browser print, and
// the operator is asking about one brand at a time anyway.
// One at a time: every run spends real money against a prepaid wallet, and
// research is something the operator watches rather than fires and forgets.
// One at a time: this reads a real bank and there is exactly one of them.
void work<{ connectionId?: string }>("bank", { concurrency: 1 }, async ({ connectionId }) => {
  if (connectionId) await syncBankConnection(connectionId);
  else await syncAllBanks();
});
/*
 * Once a day, unprompted.
 *
 * Without this the balance on the Financials screen only moved when somebody
 * pressed a button, so a figure last pulled a fortnight ago sat there looking
 * exactly like a figure pulled this morning. SimpleFIN refreshes the
 * underlying data once every 24 hours and allows roughly 24 reads in that
 * time, so daily is both as fresh as the data gets and nowhere near the limit.
 */
// A fixed hour rather than "every 24 hours from whenever this last restarted",
// which is what the old scheduler meant and which drifted with every deploy.
void scheduleCron("bank", "0 3 * * *");

/*
 * Re-queue what the calendar says is still coming.
 *
 * The queue and the database are two records of the same promise, and only one
 * of them is backed up. Moving the queue store from Redis to Postgres would
 * otherwise have dropped every delayed publish job that existed at that moment:
 * the card would still read "scheduled", the time would pass, and nothing would
 * post. The database is the copy that survives, so it is the copy that wins.
 *
 * Keyed on the target id, the same key the scheduling route uses, so a job that
 * is already queued is moved to the time it already had and nothing is
 * duplicated. That is what makes this safe on every boot rather than a one-off
 * script somebody has to remember on the day of a migration.
 *
 * Future times only. A target whose moment passed while nothing was queued is
 * left alone on purpose: publishing a client's video days late is a worse
 * outcome than not publishing it, and either way it is visible on the calendar.
 */
void (async () => {
  try {
    const coming = await prisma.postTarget.findMany({
      // Paused brands are re-queued by their resume instead.
      where: { status: "scheduled", scheduledAt: { gt: new Date() }, post: { client: { pausedAt: null } } },
      select: { id: true, scheduledAt: true, post: { select: { queuePriority: true, queuePosition: true } } },
    });
    for (const target of coming) {
      // Same time, and the post's upload order (W3) so a re-created job keeps its rush.
      const priority = uploadPriority(target.post.queuePriority, target.post.queuePosition);
      await reschedule("publish", { targetId: target.id }, target.id, target.scheduledAt!, priority);
    }
    if (coming.length) console.log(`[worker] re-queued ${coming.length} scheduled posts`);
  } catch (err) {
    console.error("[worker] could not re-queue scheduled posts:", err);
  }
})();

/*
 * The State filing deadline, checked once a day.
 *
 * On its own timer rather than inside the bank job because it has nothing to
 * do with banks: it must keep running for an operator whose bank is
 * disconnected, and a bank sync failing must not take the year's only
 * statutory deadline down with it. It says nothing on 360 days of the year.
 */
void (async () => {
  await checkFilingReminders();
})();
setInterval(
  () => {
    void checkFilingReminders();
  },
  6 * 60 * 60 * 1000,
);

void work<{ runId: string }>("research", { concurrency: 1 }, async ({ runId }) => {
  await runResearch(runId);
});

void work<{ clientId: string }>("insights", { concurrency: 1 }, async ({ clientId }) => {
  await generateInsight(clientId);
});

void work<{ runId: string }>("supergen", { concurrency: 1 }, async ({ runId }) => {
  await runSuperGenerate(runId);
});

void work<{ ideaId: string }>("ideagifs", { concurrency: 1 }, async ({ ideaId }) => {
  await runIdeaGifs(ideaId);
});

// One at a time by default: each is ffmpeg or whisper on the same disk, and
// two concurrent encodes on a small box finish later than two queued ones.
// EDIT_CONCURRENCY raises it for batch renders on a machine with the cores.
// The one queue carries asset processing (the default) and full renders.
// work() runs a fetched batch one job at a time, so batchSize alone never
// overlaps two encodes; N single-job pollers do, each failing on its own.
for (let slot = 0; slot < env.EDIT_CONCURRENCY; slot++) {
  void work<{ editAssetId?: string; editProjectId?: string; job?: string; mode?: string }>(
    "edit",
    { concurrency: 1 },
    async (data) => {
      if (data.job === "render" && data.editProjectId) {
        await renderProject(data.editProjectId);
      } else if (data.job === "reframe" && data.editAssetId) {
        await reframeAsset(data.editAssetId);
      } else if (data.job === "isolate" && data.editAssetId) {
        await isolateVoice(data.editAssetId, data.mode === "instrumental" ? "instrumental" : "voice");
      } else if (data.editAssetId) {
        await processEditAsset(data.editAssetId);
      }
    },
  );
}

// Studio clips: analyze, curate, score, refine, rescore. One at a time, for
// the same reason as edit: whisper and ffmpeg share the machine.
void work<ClipQueueData | { autoImport: string } | { clipPerf: string } | { smart: string }>("clips", { concurrency: 1 }, async (data) => {
  if ("smart" in data) {
    await refreshClientTrends(data.smart);
    await refreshJudgeTuning(data.smart);
  } else if ("autoImport" in data) await runAutoImport(data.autoImport, true);
  else if ("clipPerf" in data) await syncClipPerf(data.clipPerf);
  else await runClipStage(data);
});

/*
 * Phase 8: own-channel YouTube auto-import every 30 minutes (a few quota
 * units per playlist), clip performance every 3 hours.
 */
setInterval(() => void autoImportAll().catch((e: unknown) => console.error("[auto-import]", e)), 30 * 60_000).unref();
setInterval(() => void syncAllClipPerf().catch((e: unknown) => console.error("[clip-perf]", e)), 3 * 3600_000).unref();
// Phase 9: trend terms per client, daily (no web search; see smartAi.ts).
setInterval(() => void refreshAllTrends().catch((e: unknown) => console.error("[trends]", e)), 24 * 3600_000).unref();
// Drive trial reels: every linked folder every 5 minutes, first a minute after
// boot. driveAll itself skips a tick while the last one is still running.
const driveTick = () => void driveAll().catch((e: unknown) => console.error("[drive]", e instanceof Error ? e.message : e));
setTimeout(driveTick, 60_000).unref();
setInterval(driveTick, DRIVE_CHECK_MINUTES * 60_000).unref();

/*
 * Native Instagram DMs (F2): webhook deliveries one at a time in arrival
 * order, so a message and its edit or unsend never race. The missed-DM sync
 * every 5 minutes on a timer (skipping a tick while one is running), token
 * refresh and webhook-log pruning once a day. Polled every half second (the
 * least pg-boss allows): a webhook is a person waiting for their message to
 * show in an open Inbox (H1).
 */
void work<DmJob | { kind: "ai-draft"; threadId: string; by?: string | null } | { kind: "quota-reset" }>("dm", { concurrency: 1, pollSeconds: 0.5 }, async (job) => {
  // A person pressed "Draft with AI" in the Inbox (F5).
  if (job.kind === "ai-draft") await draftThread(job.threadId, "request", new Date(), job.by ?? null);
  // L1: just after midnight Pacific, the YouTube replies queued for the quota go out.
  else if (job.kind === "quota-reset") await replyTick();
  else await runDmJob(job);
});
void scheduleCron("dm", "30 3 * * *", { kind: "refresh" });
let dmSyncing = false;
const dmTick = () => {
  if (dmSyncing) return;
  dmSyncing = true;
  void syncDms()
    .catch((e: unknown) => console.error("[dm] sync", e instanceof Error ? e.message : e))
    .finally(() => {
      dmSyncing = false;
    });
};
setTimeout(dmTick, 90_000).unref();
setInterval(dmTick, 5 * 60_000).unref();
// DM automations (F4): queued runs (hourly budget, retries) every minute, one tick at a time.
let draining = false;
setInterval(() => {
  if (draining) return;
  draining = true;
  void drainAutomations()
    .catch((e: unknown) => console.error("[automations] drain", e instanceof Error ? e.message : e))
    .finally(() => {
      draining = false;
    });
}, 60_000).unref();

// Keyword triggers (J1, Torerone only): linked rules bound to their video once
// it is up (whatever road it took), then X, TikTok and YouTube comments read
// through Zernio and answered once each. Every 2 minutes, one pass at a time.
let triggering = false;
setInterval(() => {
  if (triggering) return;
  triggering = true;
  void rebindWaiting(prisma, zernio)
    .then(() => pollCommentTriggers(zernio))
    .catch((e: unknown) => console.error("[comment-triggers]", e instanceof Error ? e.message : e))
    .finally(() => {
      triggering = false;
    });
}, 2 * 60_000).unref();

// Reply safety (L1, Torerone only): queued keyword replies go out after their
// random delay, within each channel's per-hour cap and YouTube's daily quota,
// every 15 seconds, one pass at a time; YouTube replies with a link are looked
// at again for held for review. The quota resets at midnight Pacific: a
// pg-boss job (America/Los_Angeles, DST correct) runs a pass one minute after.
let replying = false;
async function replyTick(): Promise<void> {
  if (replying) return;
  replying = true;
  try {
    await drainCommentReplies(zernio);
  } catch (e) {
    console.error("[comment-replies]", e instanceof Error ? e.message : e);
  } finally {
    replying = false;
  }
}
setInterval(() => void replyTick(), 15_000).unref();
void scheduleCron("dm", "1 0 * * *", { kind: "quota-reset" }, { tz: "America/Los_Angeles", key: "quota-reset" });

// LinkedIn videos posted by hand (J2, Torerone only): matched to calendar
// videos when Zernio lists them (Zernio refreshes posts made outside it about
// every 90 minutes), hourly and once soon after boot.
const linkedInPass = () =>
  void detectLinkedInUploads(zernio).catch((e: unknown) => console.error("[linkedin] detect", e instanceof Error ? e.message : e));
setTimeout(linkedInPass, 3 * 60_000).unref();
setInterval(linkedInPass, 60 * 60_000).unref();

// LinkedIn's numbers kept once a week (L3, item 21, Torerone only): a pg-boss
// cron every Monday 05:00 UTC (an hour after the daily analytics pull), plus
// one run soon after boot that backfills this week's snapshot for every
// LinkedIn post on deploy. One row per post per week, so both are safe.
const linkedInSnapshot = () =>
  snapshotLinkedInMetrics(zernio).catch((e: unknown) => console.error("[linkedin] snapshot", e instanceof Error ? e.message : e));
void work<{ kind?: string }>("linkedin", { concurrency: 1 }, async () => {
  await linkedInSnapshot();
});
void scheduleCron("linkedin", "0 5 * * 1", { kind: "snapshot" });
setTimeout(() => void linkedInSnapshot(), 5 * 60_000).unref();

// TikTok DMs (TT1): every brand's TikTok chats through Zernio into the Inbox
// mirror once a minute (Zernio has no push to us), one pass at a time, so AI
// replies see new TikTok messages with no Inbox open. Reads only.
let tiktokSyncing = false;
const tiktokDmTick = () => {
  if (tiktokSyncing) return;
  tiktokSyncing = true;
  void syncZernioTikTok(zernio)
    .then((w) => w.length && console.warn("[dm] tiktok", w.join(" | ").slice(0, 500)))
    .catch((e: unknown) => console.error("[dm] tiktok sync", e instanceof Error ? e.message : e))
    .finally(() => {
      tiktokSyncing = false;
    });
};
setTimeout(tiktokDmTick, 45_000).unref();
setInterval(tiktokDmTick, 60_000).unref();

// AI replies (F5): autopilot sends that are due, then drafts for chats that
// went quiet, every 15 seconds, one beat at a time. Nothing runs for an
// account until a person turns AI replies on.
let aiBusy = false;
setInterval(() => {
  if (aiBusy) return;
  aiBusy = true;
  void aiTick()
    .catch((e: unknown) => console.error("[ai] tick", e instanceof Error ? e.message : e))
    .finally(() => {
      aiBusy = false;
    });
}, 15_000).unref();

// Landing page emails (K1): a torerone.com form saves the lead as queued and
// answers at once; this sends the video's file every 10 seconds, one pass at a time.
let landingBusy = false;
setInterval(() => {
  if (landingBusy) return;
  landingBusy = true;
  void landingEmailTick()
    .catch((e: unknown) => console.error("[landing-email] tick", e instanceof Error ? e.message : e))
    .finally(() => {
      landingBusy = false;
    });
}, 10_000).unref();

void work<{ analysisId: string }>("analyze", { concurrency: 1 }, async ({ analysisId }) => {
  await runAnalysis(analysisId);
});

void work<{ knowledgeFileId: string }>(
  "knowledge",
  { concurrency: 1 },
  async ({ knowledgeFileId }) => {
    await extractKnowledgeFile(knowledgeFileId);
  },
);

void work(
  "analytics",
  { concurrency: 1 },
  async () => {
    await ingestAnalytics();
    // LinkedIn's per-video numbers (J2, Torerone only), read per post after the general pull.
    await syncLinkedInAnalytics(zernio).catch((e: unknown) => console.error("[linkedin] sync", e instanceof Error ? e.message : e));
    // Lifetime view counts keep climbing, so refresh them on the same beat.
    await refreshYouTubeCatalogues();
    // Strictly after the catalogue refresh, which is what creates a video's row.
    // This only lays owner-only numbers over rows that already exist, so running
    // it first would silently skip every video published since yesterday.
    await syncYouTubeAnalytics();
    // Same reason and same ordering as the line above: a comment-to-DM count
    // is laid onto a video row that the catalogue sync already created, and it
    // has to be on the row before a client report is built from it.
    await syncDmStats();
    // Long-form metadata still waiting on a consent link or a Google hiccup.
    // The normal path is the confirm poll; this is the second chance.
    await sweepYouTubeEnrichment();
    // Thumbnail experiments rotate on the same daily clock their measurement
    // (the daily view capture, just written above) ticks on.
    await sweepThumbnailTests();
    // Checked daily, deletes on the week: a video posted the day after a
    // weekly sweep would otherwise sit for a fortnight, and "a week" should
    // mean a week rather than somewhere between one and two.
    await sweepPostedSources();
    // The same daily beat on a longer clock. Runs second because it is the
    // smaller job by far, and a failure here must not stop the source sweep
    // that actually keeps the disk down.
    await sweepPostedThumbnails();
  },
);
// Daily schedule plus one catch-up pull on boot (same-day dedupe inside).
// An hour after the bank sync so two heavy jobs are not started together.
void scheduleCron("analytics", "0 4 * * *");
void (async () => {
  await ingestAnalytics();
  await syncLinkedInAnalytics(zernio).catch((e: unknown) => console.error("[linkedin] sync", e instanceof Error ? e.message : e));
  await refreshYouTubeCatalogues();
  await syncYouTubeAnalytics();
  await syncDmStats();
  await sweepYouTubeEnrichment();
  await sweepThumbnailTests();
})();

/*
 * A heartbeat, so the app can say when this process is not running.
 *
 * Without it a dead worker is invisible: an upload is accepted, its job goes
 * on the queue, and the card sits at "Queued for processing" forever with
 * nothing anywhere saying why. That is exactly what happened, and the videos
 * looked like the broken thing when the worker was the broken thing.
 *
 * A timestamp that has to be refreshed rather than a flag, because a worker
 * that is killed cannot clear a flag on the way out, and a stale "running" is
 * worse than no signal. This was a Redis key with a TTL, which expired by
 * itself; Postgres has none, so the reader judges it by age instead and the
 * guarantee is the same.
 */
/*
 * Ask the platform whether the posts it accepted actually went up.
 *
 * Every 60 seconds, on a timer rather than a queue, because it is a handful of
 * reads against posts that are already in flight and it needs to keep running
 * whatever else is queued. A publish usually settles inside a minute, so the
 * calendar moves from pulsing to posted while the operator is still looking at
 * it, and a refusal turns red instead of never arriving.
 */
void confirmPublishing(zernio);
setInterval(() => {
  void confirmPublishing(zernio).catch((err: unknown) =>
    console.error("[worker] confirm pass failed:", err),
  );
}, 60_000).unref();

const HEARTBEAT_SECONDS = 30;

const beat = () => {
  const beatAt = new Date();
  void prisma.workerHeartbeat
    .upsert({
      where: { id: "worker" },
      create: { id: "worker", beatAt },
      update: { beatAt },
    })
    // Never throw out of a timer: an unhandled rejection here would take down
    // the process this is supposed to be reporting on.
    .catch((err: unknown) => console.error("[worker] heartbeat failed:", err));
};
beat();
setInterval(beat, HEARTBEAT_SECONDS * 1000).unref();

console.log(
  `[toreroflow-worker] queues: media, publish, analytics, insights, research, bank, edit, analyze, knowledge, supergen, clips (provider: ${zernio ? "zernio" : "dryrun"}, youtube: ${youtube ? "on" : "off"})`,
);
