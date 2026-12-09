// The caller's address for the public routes' limits (signatures, landing
// pages): off a server the socket is the truth, behind Caddy the last
// X-Forwarded-For entry, never the spoofable first.
import assert from "node:assert/strict";

const { env } = await import("../env");
const { clientIp } = await import("./rateLimit");

const fakeReq = (ip: string, xff?: string) => ({ ip, headers: xff ? { "x-forwarded-for": xff } : {} }) as never;
env.IS_PRODUCTION = false;
assert.equal(clientIp(fakeReq("10.0.0.2", "6.6.6.6, 1.2.3.4")), "10.0.0.2", "off a server the socket is the truth");
env.IS_PRODUCTION = true;
assert.equal(clientIp(fakeReq("10.0.0.2", "6.6.6.6, 1.2.3.4")), "1.2.3.4", "behind Caddy: the entry Caddy appended, not the spoofable first");
assert.equal(clientIp(fakeReq("10.0.0.2")), "10.0.0.2");
env.IS_PRODUCTION = false;

console.log("rateLimit.check: all checks passed");
