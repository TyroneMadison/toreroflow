import type { PrismaClient } from "@prisma/client";
import { isOwnBrand } from "@toreroflow/core";

/**
 * Tie a LinkedIn post Tyrone made by hand to its calendar video (J2, Torerone
 * only): that video's LinkedIn target carries the post id and link, the way a
 * post Toreroflow published itself does after the publish confirmation. Shared
 * by the worker (a sure match) and the API (Confirm match, a pasted link).
 *
 * - The same post already on a target: that target, nothing written twice.
 * - The video has a LinkedIn target that failed: reused, now posted.
 * - The video is scheduled to LinkedIn from Toreroflow, or already carries a
 *   different LinkedIn post: refused with a reason, never overwritten.
 * - Otherwise a new posted target, marked options.linkedinManual, which the
 *   publish worker never picks up (it only runs scheduled targets).
 */
export type TagResult =
  | { ok: true; targetId: string; created: boolean }
  | { ok: false; reason: "torerone_only" | "not_found" | "scheduled" | "already_linked"; message: string };

export async function tagLinkedInPost(
  prisma: PrismaClient,
  input: {
    clientId: string;
    socialAccountId: string;
    calendarPostId: string;
    linkedinPostId: string;
    url: string | null;
    postedAt: Date | null;
  },
): Promise<TagResult> {
  const client = await prisma.client.findUnique({ where: { id: input.clientId }, select: { name: true } });
  if (!client || !isOwnBrand(client.name)) return { ok: false, reason: "torerone_only", message: "LinkedIn is Torerone only." };
  const post = await prisma.post.findFirst({
    where: { id: input.calendarPostId, clientId: input.clientId, deletedAt: null },
    select: { id: true, targets: { where: { socialAccountId: input.socialAccountId }, select: { id: true, status: true, platformPostId: true } } },
  });
  if (!post) return { ok: false, reason: "not_found", message: "That calendar video is gone." };

  const same = await prisma.postTarget.findFirst({
    where: { socialAccountId: input.socialAccountId, platformPostId: input.linkedinPostId },
    select: { id: true, postId: true },
  });
  if (same) {
    if (same.postId === post.id) return { ok: true, targetId: same.id, created: false };
    return { ok: false, reason: "already_linked", message: "This LinkedIn post is already on another calendar video." };
  }
  const mine = post.targets[0];
  if (mine && (mine.status === "scheduled" || mine.status === "publishing")) {
    return { ok: false, reason: "scheduled", message: "This video is scheduled to LinkedIn from Toreroflow. Remove that first." };
  }
  if (mine && mine.status === "posted" && mine.platformPostId) {
    return { ok: false, reason: "already_linked", message: "This video already has its LinkedIn post." };
  }
  const data = {
    status: "posted" as const,
    platformPostId: input.linkedinPostId,
    remoteUrl: input.url,
    publishedAt: input.postedAt ?? new Date(),
    error: null,
  };
  if (mine) {
    await prisma.postTarget.update({ where: { id: mine.id }, data });
    return { ok: true, targetId: mine.id, created: false };
  }
  const made = await prisma.postTarget.create({
    data: {
      postId: post.id,
      socialAccountId: input.socialAccountId,
      platform: "linkedin",
      scheduledAt: input.postedAt ?? new Date(),
      options: { linkedinManual: true },
      ...data,
    },
    select: { id: true },
  });
  return { ok: true, targetId: made.id, created: true };
}
