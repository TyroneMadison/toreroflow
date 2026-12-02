// tagLinkedInPost (J2): ties a LinkedIn post made by hand to its calendar
// video, never overwriting a scheduled post or another LinkedIn post, and
// only on Torerone. In-memory Prisma.
import assert from "node:assert/strict";
import { tagLinkedInPost } from "./linkedinTag";

type Row = Record<string, any>;
let targets: Row[] = [];
const clients: Row = { tor: { name: "Torerone" }, dud: { name: "Dud Rents" } };
const posts: Row[] = [
  { id: "p1", clientId: "tor", deletedAt: null },
  { id: "p2", clientId: "tor", deletedAt: null },
  { id: "p3", clientId: "tor", deletedAt: null },
  { id: "pd", clientId: "dud", deletedAt: null },
];
let n = 0;
const prisma = {
  client: { findUnique: async ({ where }: Row) => clients[where.id] ?? null },
  post: {
    findFirst: async ({ where, select }: Row) => {
      const p = posts.find((x) => x.id === where.id && x.clientId === where.clientId);
      return p ? { id: p.id, targets: targets.filter((t) => t.postId === p.id && t.socialAccountId === select.targets.where.socialAccountId) } : null;
    },
  },
  postTarget: {
    findFirst: async ({ where }: Row) => targets.find((t) => t.socialAccountId === where.socialAccountId && t.platformPostId === where.platformPostId) ?? null,
    update: async ({ where, data }: Row) => Object.assign(targets.find((t) => t.id === where.id)!, data),
    create: async ({ data }: Row) => {
      const row = { id: `t${++n}`, ...data };
      targets.push(row);
      return row;
    },
  },
} as never;

const base = { clientId: "tor", socialAccountId: "sa-li", url: "https://www.linkedin.com/feed/update/urn:li:share:1/", postedAt: new Date("2026-12-02T15:00:00Z") };

const made = await tagLinkedInPost(prisma, { ...base, calendarPostId: "p1", linkedinPostId: "urn:li:share:1" });
assert.ok(made.ok && made.created, "a new posted LinkedIn target");
assert.deepEqual(
  (({ postId, platform, status, platformPostId, remoteUrl, options }) => ({ postId, platform, status, platformPostId, remoteUrl, options }))(targets[0]!),
  { postId: "p1", platform: "linkedin", status: "posted", platformPostId: "urn:li:share:1", remoteUrl: base.url, options: { linkedinManual: true } },
);
const again = await tagLinkedInPost(prisma, { ...base, calendarPostId: "p1", linkedinPostId: "urn:li:share:1" });
assert.ok(again.ok && !again.created && again.targetId === made.targetId, "the same post twice: nothing new");
const elsewhere = await tagLinkedInPost(prisma, { ...base, calendarPostId: "p2", linkedinPostId: "urn:li:share:1" });
assert.equal(!elsewhere.ok && elsewhere.reason, "already_linked", "one LinkedIn post, one video");
const second = await tagLinkedInPost(prisma, { ...base, calendarPostId: "p1", linkedinPostId: "urn:li:share:2" });
assert.equal(!second.ok && second.reason, "already_linked", "a video keeps its LinkedIn post");

targets.push({ id: "t-sched", postId: "p2", socialAccountId: "sa-li", platform: "linkedin", status: "scheduled", platformPostId: null });
const sched = await tagLinkedInPost(prisma, { ...base, calendarPostId: "p2", linkedinPostId: "urn:li:share:3" });
assert.equal(!sched.ok && sched.reason, "scheduled", "a video on its way to LinkedIn is never overwritten");
assert.equal(targets.find((t) => t.id === "t-sched")!.status, "scheduled");

targets.push({ id: "t-fail", postId: "p3", socialAccountId: "sa-li", platform: "linkedin", status: "failed", platformPostId: null, error: "boom" });
const reuse = await tagLinkedInPost(prisma, { ...base, calendarPostId: "p3", linkedinPostId: "urn:li:share:4" });
assert.ok(reuse.ok && !reuse.created && reuse.targetId === "t-fail", "a failed LinkedIn target is reused");
assert.deepEqual((({ status, platformPostId, error }) => ({ status, platformPostId, error }))(targets.find((t) => t.id === "t-fail")!), { status: "posted", platformPostId: "urn:li:share:4", error: null });

const dud = await tagLinkedInPost(prisma, { ...base, clientId: "dud", calendarPostId: "pd", linkedinPostId: "urn:li:share:5" });
assert.equal(!dud.ok && dud.reason, "torerone_only");
assert.equal(targets.some((t) => t.postId === "pd"), false, "nothing written for another brand");
const gone = await tagLinkedInPost(prisma, { ...base, calendarPostId: "nope", linkedinPostId: "urn:li:share:6" });
assert.equal(!gone.ok && gone.reason, "not_found");

console.log("linkedinTag.check ok");
