// LinkedIn in the schedule route (J2): Torerone only, one video of 3 seconds
// to 10 minutes, 3,000 caption characters; X is never a publish target; other
// brands and other platforms schedule exactly as before. No database, no network.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "li-schedule-"));
// L3 item 26: real files for the preflight (a good H.264/AAC MP4 and an MPEG-4 Part 2 one).
const { spawnSync } = await import("node:child_process");
const clip = (name: string, codec: string[]) => {
  const r = spawnSync(process.env.FFMPEG_PATH ?? "ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=4", "-f", "lavfi", "-i", "sine=duration=4", "-shortest", ...codec, "-b:v", "800k", "-c:a", "aac", path.join(process.env.STORAGE_DIR!, name)]);
  assert.equal(r.status, 0, String(r.stderr).slice(-300));
};
clip("tor.mp4", ["-c:v", "libx264", "-preset", "ultrafast"]);
clip("mpeg.mp4", ["-c:v", "mpeg4"]);
process.env.PUBLISH_PROVIDER = "zernio";
process.env.PUBLISH_PROVIDER_API_KEY = "test-key";
globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { getPrisma } = await import("@toreroflow/db");
const { postRoutes } = await import("./posts");

const acct = (id: string, platform: string) => ({ id, platform, status: "connected", handle: "h", providerAccountId: `z-${id}`, tokensEncrypted: "provider:zernio" });
const torAccounts = [acct("li", "linkedin"), acct("ig", "instagram"), acct("x", "x")];
const dudAccounts = [acct("dli", "linkedin"), acct("dig", "instagram")];

function asset(id: string, brand: "Torerone" | "Dud Rents", extra: Record<string, unknown> = {}) {
  return {
    id,
    clientId: brand,
    kind: "video",
    status: "ready",
    storageKey: `${id}.mp4`,
    sourceDeletedAt: null,
    durationSec: 60,
    format: "short_form",
    draftCopy: { name: "Free starter guide", description: "Free starter guide for new creators." },
    client: { id: brand, name: brand, socialAccounts: brand === "Torerone" ? torAccounts : dudAccounts },
    ...extra,
  };
}
const assets: Record<string, Record<string, unknown>> = {
  tor: asset("tor", "Torerone"),
  long: asset("long", "Torerone", { durationSec: 601 }),
  tiny: asset("tiny", "Torerone", { durationSec: 2 }),
  carousel: asset("carousel", "Torerone", { kind: "carousel", slideKeys: ["a.jpg", "b.jpg"] }),
  wordy: asset("wordy", "Torerone", { draftCopy: { name: "Wordy", description: "x".repeat(3001) } }),
  dud: asset("dud", "Dud Rents"),
  mpeg: asset("mpeg", "Torerone"),
};

type Created = { data: { targets: { create: Array<Record<string, unknown>> } } };
let created: Created | null = null;
const prisma = getPrisma();
const stub = (name: string, value: unknown) => Object.defineProperty(prisma, name, { value });
stub("mediaAsset", { findFirst: async ({ where }: { where: { id: string } }) => (assets[where.id] ? { ...assets[where.id] } : null) });
stub("user", { findFirst: async () => ({ id: "owner1" }) });
stub("contentIdea", { findFirst: async () => null });
stub("post", {
  create: async (args: Created) => {
    created = args;
    throw new Error("stop-before-enqueue");
  },
});

const app = Fastify();
await app.register(jwt, { secret: "li-schedule-check" });
await app.register(postRoutes);
const token = app.jwt.sign({ sub: "owner1", agencyId: "agencyA" });
const later = new Date(Date.now() + 3 * 3600_000).toISOString();
const schedule = (id: string, body: object) =>
  app.inject({ method: "POST", url: `/media/${id}/schedule`, headers: { authorization: `Bearer ${token}` }, payload: { scheduledAt: later, ...body } });

// Another brand: LinkedIn is refused (accounts or the older platforms form), Instagram is unchanged.
let res = await schedule("dud", { platforms: ["linkedin"], accountIds: ["dli"] });
assert.equal(res.statusCode, 403);
assert.equal(res.json().reason, "torerone_only");
res = await schedule("dud", { platforms: ["linkedin"] });
assert.equal(res.statusCode, 403, "the older platforms-only form too");
assert.equal(created, null);
res = await schedule("dud", { platforms: ["instagram"], accountIds: ["dig"] });
assert.ok(created, `Dud Rents still schedules Instagram: ${res.body}`);

// Torerone: LinkedIn schedules as one more target, with the caption every platform gets.
created = null;
res = await schedule("tor", { platforms: ["linkedin", "instagram"], accountIds: ["li", "ig"] });
assert.ok(created, res.body);
const targets = (created as Created).data.targets.create;
assert.deepEqual(targets.map((t) => t.platform), ["linkedin", "instagram"]);
const li = targets.find((t) => t.platform === "linkedin")!;
assert.equal(li.socialAccountId, "li");
assert.match(String(li.caption), /Free starter guide for new creators\./);
assert.equal(li.options, undefined, "LinkedIn carries no options");

// Torerone limits.
for (const [id, why] of [["long", /10:00/], ["tiny", /3 seconds/], ["carousel", /not a carousel/]] as const) {
  created = null;
  res = await schedule(id, { platforms: ["linkedin"], accountIds: ["li"] });
  assert.equal(res.statusCode, 400, `${id}: ${res.body}`);
  assert.match(res.json().detail, why);
  assert.equal(created, null);
}
res = await schedule("wordy", { platforms: ["linkedin"], accountIds: ["li"] });
assert.equal(res.statusCode, 400);
assert.match(res.json().error, /caption too long for linkedin/);

// ---- L3 item 26: the preflight on the file, before anything is made or queued ----
created = null;
res = await schedule("mpeg", { platforms: ["linkedin"], accountIds: ["li"] });
assert.equal(res.statusCode, 400, res.body);
assert.equal(res.json().reason, "linkedin_preflight");
assert.match(res.json().detail, /LinkedIn needs H\.264 video\. This file is MPEG4/);
assert.equal(created, null, "nothing is made, nothing reaches Zernio");
created = null;
res = await schedule("mpeg", { platforms: ["instagram"], accountIds: ["ig"] });
assert.ok(created, "the LinkedIn preflight never touches another platform's schedule");

// ---- L3 item 25: LinkedIn's own box posts exactly as typed; the others keep the shared caption ----
const link = "https://torerone.com/v/free-starter-guide?utm_source=linkedin&utm_medium=post&utm_campaign=free-starter-guide";
created = null;
res = await schedule("tor", { platforms: ["linkedin", "instagram"], accountIds: ["li", "ig"], linkedin: { caption: `My own LinkedIn words\n\n${link}`, slug: "free-starter-guide" } });
assert.ok(created, res.body);
const boxed = (created as Created).data.targets.create;
assert.equal(boxed.find((t) => t.platform === "linkedin")!.caption, `My own LinkedIn words\n\n${link}`, "the box, as typed: no caption block, link kept");
assert.match(String(boxed.find((t) => t.platform === "instagram")!.caption), /Free starter guide for new creators\./, "Instagram unchanged");
created = null;
res = await schedule("tor", { platforms: ["linkedin"], accountIds: ["li"], linkedin: { caption: "x".repeat(2990) }, hashtags: ["one", "two", "three"] });
assert.equal(res.statusCode, 400, "the box plus its hashtags over 3,000 is refused");
assert.match(res.json().error, /caption too long for linkedin/);
created = null;
res = await schedule("dud", { platforms: ["instagram"], accountIds: ["dig"], linkedin: { caption: "ignored" } });
assert.ok(created);
assert.match(String((created as Created).data.targets.create[0]!.caption), /Free starter guide/, "a box with no LinkedIn account changes nothing");

// X is never an upload target.
created = null;
res = await schedule("tor", { platforms: ["x"], accountIds: ["x"] });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "not_a_publish_platform");
assert.equal(created, null);

console.log("linkedinSchedule.check ok");
