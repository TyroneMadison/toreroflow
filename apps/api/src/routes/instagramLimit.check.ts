// The composer's Instagram allowance through the real auth hook and route,
// Zernio mocked: any bot may read it, and another agency's brand is not found.
import assert from "node:assert/strict";

process.env.PUBLISH_PROVIDER = "zernio";
process.env.PUBLISH_PROVIDER_API_KEY = "sk_agency";

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { getPrisma } = await import("@toreroflow/db");
const { instagramLimitRoutes } = await import("./instagramLimit");

const CLIENT = {
  id: "client1",
  agencyId: "agencyA",
  providerProfileId: "prof1",
  socialAccounts: [
    { id: "sa-ig", platform: "instagram", handle: "dudrents", providerAccountId: "z-ig" },
    { id: "sa-tt", platform: "tiktok", handle: "dudrents", providerAccountId: "z-tt" },
  ],
};
Object.defineProperty(getPrisma(), "client", {
  value: {
    findFirst: async ({ where }: { where: { id: string; agencyId: string } }) =>
      where.id === CLIENT.id && where.agencyId === CLIENT.agencyId ? CLIENT : null,
  },
});

const calls: { url: string; auth: string }[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  calls.push({ url, auth: headers.Authorization ?? "" });
  return new Response(JSON.stringify({ used: 3, total: 50 }), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const app = Fastify();
await app.register(jwt, { secret: "instagram-limit-check" });
await app.register(instagramLimitRoutes);

const bot = app.jwt.sign({ sub: "deploy-script", agencyId: "agencyA", role: "bot" });
const stranger = app.jwt.sign({ sub: "u9", agencyId: "agencyB" });
const as = (t: string) => ({ authorization: `Bearer ${t}` });

let res = await app.inject({ method: "GET", url: "/clients/client1/instagram-limit", headers: as(bot) });
assert.equal(res.statusCode, 200, res.body);
assert.equal(calls.at(-1)!.url, "https://zernio.com/api/v1/accounts/z-ig/instagram/publishing-limit");
assert.equal(calls.at(-1)!.auth, "Bearer sk_agency");
assert.equal(res.json().accountId, "sa-ig");

res = await app.inject({ method: "GET", url: "/clients/client1/instagram-limit", headers: as(stranger) });
assert.equal(res.statusCode, 404, "another agency's brand is not found");

await app.close();
console.log("instagramLimit.check: all checks passed");
