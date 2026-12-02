// Calendar-linked keyword triggers (J1): a previous video binds at once, a
// scheduled one waits and binds when it publishes (also a later-bound video
// through the sweep), the post id is fetched from the provider when the
// target lacks it, and nothing ever runs for a brand that is not Torerone.
import assert from "node:assert/strict";
import { bindPostTarget, formLinkFor, landingSlugFor, linkedVideoFor, rebindWaiting, resolveBind, type TriggerZernio } from "./triggerBind";

type Row = Record<string, any>;
const clients: Row = { tor: { name: "Torerone", providerProfileId: "prof-t" }, dud: { name: "Dud Rents", providerProfileId: "prof-d" } };
const socials: Row = { "sa-tt": { providerAccountId: "z-tt", handle: "torerone" }, "sa-ig": { providerAccountId: "z-ig", handle: "tore.rone" }, "sa-dud": { providerAccountId: "z-dud", handle: "dudrents" } };
let targets: Row[] = [];
let posts: Row[] = [];
let rules: Row[] = [];
const updates: Array<{ id: string; data: Row }> = [];

const apply = (row: Row, data: Row) => Object.assign(row, data);
const prisma = {
  dmAutomation: {
    findUnique: async ({ where }: Row) => {
      const r = rules.find((x) => x.id === where.id);
      if (!r) return null;
      const post = posts.find((p) => p.id === r.linkedPostId);
      return { ...r, client: clients[r.clientId], socialAccount: socials[r.socialAccountId], linkedPost: post ? { deletedAt: post.deletedAt ?? null, targets: targets.filter((t) => t.postId === post.id) } : null };
    },
    findMany: async ({ where }: Row) =>
      rules
        .filter((r) => !r.deletedAt && (where.linkedPostId ? r.linkedPostId === where.linkedPostId && r.socialAccountId === where.socialAccountId && r.bindStatus !== "bound" : r.bindStatus === where.bindStatus))
        .map((r) => ({ id: r.id, client: { name: clients[r.clientId].name } })),
    update: async ({ where, data }: Row) => {
      updates.push({ id: where.id, data });
      return apply(rules.find((x) => x.id === where.id)!, data);
    },
  },
  postTarget: {
    findUnique: async ({ where }: Row) => targets.find((t) => t.id === where.id) ?? null,
    update: async ({ where, data }: Row) => apply(targets.find((t) => t.id === where.id)!, data),
  },
  post: { findUnique: async ({ where }: Row) => ({ mediaAsset: { draftCopy: { title: posts.find((p) => p.id === where.id)?.title }, originalName: "clip.mp4" } }) },
} as never;

const lookups: string[] = [];
const zernio: TriggerZernio = {
  postStatus: async (id) => {
    lookups.push(id);
    return { platforms: [{ platform: "tiktok", accountId: "z-tt", platformPostId: id === "zp-late" ? "7442" : null, url: "https://www.tiktok.com/@torerone/video/7442" }] };
  },
};

const base = { status: "live", deletedAt: null, bindStatus: "waiting", boundPostId: null, boundUrl: null, bindError: null, delivery: "reply" };
posts = [{ id: "p-prev", title: "Old guide" }, { id: "p-next", title: "New guide" }, { id: "p-late", title: "Late id" }];
targets = [
  { id: "t-prev", postId: "p-prev", socialAccountId: "sa-ig", platform: "instagram", status: "posted", scheduledAt: null, platformPostId: "17900000000000001", remoteUrl: "https://instagram.com/p/x", remotePostId: "zp-prev" },
  { id: "t-next", postId: "p-next", socialAccountId: "sa-tt", platform: "tiktok", status: "scheduled", scheduledAt: "2026-12-10T15:00:00Z", platformPostId: null, remoteUrl: null, remotePostId: null },
  { id: "t-late", postId: "p-late", socialAccountId: "sa-tt", platform: "tiktok", status: "posted", scheduledAt: null, platformPostId: null, remoteUrl: null, remotePostId: "zp-late" },
];
rules = [
  { ...base, id: "r-ig", clientId: "tor", socialAccountId: "sa-ig", platform: "instagram", delivery: "dm", linkedPostId: "p-prev" },
  { ...base, id: "r-tt", clientId: "tor", socialAccountId: "sa-tt", platform: "tiktok", linkedPostId: "p-next" },
  { ...base, id: "r-late", clientId: "tor", socialAccountId: "sa-tt", platform: "tiktok", linkedPostId: "p-late" },
  { ...base, id: "r-dud", clientId: "dud", socialAccountId: "sa-dud", platform: "tiktok", linkedPostId: "p-next" },
];

// 1. A previous video binds immediately (the target already has its post id).
await resolveBind(prisma, zernio, "r-ig");
assert.equal(rules[0]!.bindStatus, "bound");
assert.equal(rules[0]!.boundPostId, "17900000000000001");

// 2. A scheduled video waits for publish.
await resolveBind(prisma, zernio, "r-tt");
assert.equal(rules[1]!.bindStatus, "waiting");
assert.match(rules[1]!.bindError, /^Waiting for publish/);

// 3. The post id comes from the provider when the target lacks it, and is written back.
await resolveBind(prisma, zernio, "r-late");
assert.equal(rules[2]!.bindStatus, "bound");
assert.equal(rules[2]!.boundPostId, "7442");
assert.equal(targets[2]!.platformPostId, "7442");

// 4. It publishes: the waiting rule binds on the publish confirmation (Dud Rents' is skipped).
targets[1]!.status = "posted";
targets[1]!.platformPostId = "7550";
targets[1]!.remoteUrl = "https://www.tiktok.com/@torerone/video/7550";
assert.equal(await bindPostTarget(prisma, zernio, "t-next"), 1);
assert.equal(rules[1]!.bindStatus, "bound");
assert.equal(rules[1]!.boundPostId, "7550");
assert.equal((await linkedVideoFor(prisma, rules[1] as never))?.link, "https://www.tiktok.com/@torerone/video/7550");

// 6. Never for another brand.
const before = JSON.stringify(rules[3]);
const n0 = updates.filter((u) => u.id === "r-dud").length;
await resolveBind(prisma, zernio, "r-dud");
await rebindWaiting(prisma, zernio);
assert.equal(JSON.stringify(rules[3]), before);
assert.equal(updates.filter((u) => u.id === "r-dud").length, n0);

// X is not on the calendar: an X rule keeps the video (title, form link) and answers any X post.
rules.push({ ...base, id: "r-x", clientId: "tor", socialAccountId: "sa-tt", platform: "x", delivery: "dm", linkedPostId: "p-next" });
await resolveBind(prisma, zernio, "r-x");
assert.equal(rules.at(-1)!.bindStatus, null, "X: no waiting, answers any X post");
assert.equal(rules.at(-1)!.linkedPostId, "p-next", "X keeps the video for its form link");

// 7. Unlinking clears the bind.
rules[0]!.linkedPostId = null;
await resolveBind(prisma, zernio, "r-ig");
assert.equal(rules[0]!.bindStatus, null);
assert.equal(rules[0]!.boundPostId, null);

// 8. The form link adapter: no enabled landing page for the video, so no link.
const noPages = { ...(prisma as object), landingPage: { findFirst: async () => null } } as never;
assert.equal(await landingSlugFor(noPages, "p-next"), null);
assert.equal(await formLinkFor(noPages, { linkedPostId: "p-next", platform: "tiktok", delivery: "reply" }, "GUIDE"), null);
const withPages = { ...(prisma as object), landingPage: { findFirst: async ({ where }: Row) => (where.calendarPostId === "p-next" && where.enabled ? { slug: "new-guide" } : null) } } as never;
assert.equal(await landingSlugFor(withPages, "p-next"), "new-guide", "the enabled landing page's slug");
assert.equal(await formLinkFor(withPages, { linkedPostId: "p-next", platform: "tiktok", delivery: "reply" }, "GUIDE"), "https://torerone.com/v/new-guide?kw=GUIDE&utm_source=tiktok&utm_medium=comment&utm_campaign=new-guide&utm_content=GUIDE");

console.log("triggerBind.check ok");
