/** Local so the file stays part of the app's typecheck without pulling in node types. */
const assert = {
  equal(actual: unknown, expected: unknown, message = "") {
    if (actual !== expected) throw new Error(`${message} expected ${String(expected)}, got ${String(actual)}`);
  },
  match(actual: string, re: RegExp, message = "") {
    if (!re.test(actual)) throw new Error(`${message} expected ${JSON.stringify(actual)} to match ${re}`);
  },
};

import type { LinkedInStatus } from "@toreroflow/core";
import { linkedinGrants, linkedinManualLine, linkedinWhere, tickedByDefault, uploadAccounts } from "./linkedin";
import { PLATFORMS } from "./platforms";
import { schedulePlatformBlock } from "./shortsSchedule";

// LinkedIn on the desktop (J2): the schedule picker, the Connected Accounts row.

const accounts = [
  { id: "ig", platform: "instagram", status: "connected" },
  { id: "li", platform: "linkedin", status: "connected" },
  { id: "x", platform: "x", status: "connected" },
  { id: "tt", platform: "tiktok", status: "needs_reconnect" },
];
const ids = (a: Array<{ id: string }>) => a.map((x) => x.id).join(",");
assert.equal(ids(uploadAccounts({ name: "Torerone", accounts })), "ig,li", "Torerone: LinkedIn offered, X never");
assert.equal(ids(uploadAccounts({ name: " torerone ", accounts })), "ig,li", "any case, trimmed");
assert.equal(ids(uploadAccounts({ name: "Dud Rents", accounts })), "ig", "another brand: no LinkedIn, no X");
assert.equal(ids(uploadAccounts({ name: "Caleb", accounts })), "ig");
assert.equal(uploadAccounts(null).length, 0);
assert.equal(tickedByDefault({ platform: "linkedin" }), false, "LinkedIn is ticked only on purpose");
assert.equal(tickedByDefault({ platform: "instagram" }), true);
assert.equal(PLATFORMS.includes("x" as never), false, "X is in no connect list or picker");
assert.equal(PLATFORMS.includes("linkedin" as never), false, "LinkedIn is not in the generic connect list");

const video = { kind: "video", format: "short_form" as string | null, durationSec: 42 };
assert.equal(schedulePlatformBlock("linkedin", video), null);
assert.match(schedulePlatformBlock("linkedin", { ...video, durationSec: 601 })!, /10:00/);
assert.match(schedulePlatformBlock("linkedin", { ...video, kind: "carousel" })!, /Instagram and TikTok only/);

const s: LinkedInStatus = {
  connected: true,
  handle: "Tyrone Madison",
  accountType: "personal",
  zernioProfile: { id: "p1", name: "Default", isBrandProfile: false },
  uploads: { scope: "w_member_social", granted: true },
  analytics: { scope: "r_member_postAnalytics", granted: false },
  note: "",
  manual: { tagged: 1, waiting: 2 },
  live: true,
};
assert.equal(linkedinWhere(s), 'Personal profile, Zernio profile "Default" (not this brand\'s own, works as is)');
assert.equal(linkedinWhere({ ...s, zernioProfile: { id: "p2", name: "Torerone", isBrandProfile: true } }), 'Personal profile, Zernio profile "Torerone"');
assert.equal(linkedinWhere({ ...s, zernioProfile: null, accountType: null }), "LinkedIn account");
const g = linkedinGrants(s);
assert.equal(g.length, 2, "uploads and analytics only");
assert.equal(`${g[0]!.label}:${g[0]!.ok}|${g[1]!.label}:${g[1]!.ok}`, "Uploads:true|Analytics:false");
assert.equal(linkedinManualLine(s), "1 posted by hand is tied to calendar videos, 2 wait for you to confirm in the calendar.");
assert.equal(linkedinManualLine({ ...s, manual: { tagged: 0, waiting: 0 } }), null);
for (const line of [linkedinWhere(s), linkedinManualLine(s)!]) assert.equal(line.includes("\u2014"), false, "no em dash");

console.log("linkedin.check (desktop) ok");
