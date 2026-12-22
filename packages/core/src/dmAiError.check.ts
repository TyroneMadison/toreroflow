import assert from "node:assert/strict";
import { DM_AI_ERROR_TEXT, dmAiErrorKind, dmAiErrorStops, dmAiOnKeys } from "./dmAiError";

/** An error in the shape the Claude SDK throws: status, the parsed body under `error`, and a message that repeats the body. */
const sdk = (status: number, type: string, message: string, details?: { error_code: string }) => ({
  status,
  error: { type: "error", error: { type, message, ...(details ? { details } : {}) }, request_id: "req_fixture" },
  message: `${status} ${JSON.stringify({ type: "error", error: { type, message } })}`,
});

assert.equal(dmAiErrorKind(sdk(401, "authentication_error", "invalid x-api-key")), "key");
assert.equal(dmAiErrorKind(sdk(403, "permission_error", "Your API key does not have permission")), "key");
assert.equal(dmAiErrorKind(sdk(400, "invalid_request_error", "This organization has been disabled.")), "key");
assert.equal(dmAiErrorKind(sdk(402, "billing_error", "There's an issue with your billing")), "billing");
assert.equal(dmAiErrorKind(sdk(400, "invalid_request_error", "Your credit balance is too low to access the API")), "billing");

// The limit a person sets in the Console answers 400, not 429. Reading only 429 would leave the owner without a text.
assert.equal(dmAiErrorKind(sdk(400, "invalid_request_error", "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.")), "limit");
assert.equal(dmAiErrorKind(sdk(400, "invalid_request_error", "You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.")), "limit");
// The tier's monthly cap answers 429 with this code and no retry-after.
assert.equal(
  dmAiErrorKind(sdk(429, "rate_limit_error", "You have reached your API usage limits: your organization has crossed its monthly API usage threshold", { error_code: "enforced_spend_limit_reached" })),
  "limit",
);

// These pass on their own.
assert.equal(dmAiErrorKind(sdk(429, "rate_limit_error", "This request would exceed your rate limit")), "busy");
assert.equal(dmAiErrorKind(sdk(529, "overloaded_error", "Overloaded")), "busy");
assert.equal(dmAiErrorKind(sdk(500, "api_error", "Internal server error")), "busy");
assert.equal(dmAiErrorKind(new Error("Request timed out.")), "busy");
assert.equal(dmAiErrorKind(new Error("Connection error.")), "busy");

// A plain bad request is none of them, and odd inputs do not throw.
assert.equal(dmAiErrorKind(sdk(400, "invalid_request_error", "max_tokens: field required")), "other");
for (const odd of [null, undefined, "x", 7, {}, { status: "401" }, { error: null }, { error: { error: null } }]) assert.equal(dmAiErrorKind(odd), "other");

assert.deepEqual(
  (["key", "limit", "billing", "busy", "other"] as const).map(dmAiErrorStops),
  [true, true, true, false, false],
);
for (const s of Object.values(DM_AI_ERROR_TEXT)) {
  assert.ok(s.length > 20 && !/[{}"]|req_|sk-ant|[\u2012-\u2015]/.test(s), `not plain words: ${s}`);
}

// ---- the backup key ----
const NO_CREDIT = sdk(400, "invalid_request_error", "Your credit balance is too low to access the API");
const REFUSED = sdk(401, "authentication_error", "invalid x-api-key");
const LIMIT = sdk(400, "invalid_request_error", "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.");
const BUSY = sdk(529, "overloaded_error", "Overloaded");
/** One call with an answer or an error per key ("" is the server's key): the keys it was made on, what onBackup heard, and how it ended. */
const onKeys = async (b: { anthropicKey: string | null; backupKey: string | null }, errors: Record<string, unknown>) => {
  const tried: string[] = [];
  const heard: string[] = [];
  const end = await dmAiOnKeys(
    b,
    async (k = "") => {
      tried.push(k);
      if (errors[k]) throw errors[k];
      return `by ${k}`;
    },
    (kind) => void heard.push(kind),
  ).catch((e: unknown) => ({ threw: e }));
  return { tried, heard, end };
};
const TWO = { anthropicKey: "first", backupKey: "second" };
assert.deepEqual(await onKeys(TWO, {}), { tried: ["first"], heard: [], end: "by first" }, "a first key that works is the only one asked");
for (const [e, kind] of [[NO_CREDIT, "billing"], [LIMIT, "limit"], [REFUSED, "key"]] as const) {
  assert.deepEqual(await onKeys(TWO, { first: e }), { tried: ["first", "second"], heard: [kind], end: "by second" }, `${kind}: the backup takes over, and why is said once`);
}
for (const e of [BUSY, new Error("Request timed out."), sdk(400, "invalid_request_error", "max_tokens: field required")]) {
  assert.deepEqual(await onKeys(TWO, { first: e }), { tried: ["first"], heard: [], end: { threw: e } }, "busy, timed out or a bad request: never the other key");
}
assert.deepEqual(await onKeys(TWO, { first: NO_CREDIT, second: LIMIT }), { tried: ["first", "second"], heard: [], end: { threw: LIMIT } }, "both out: the backup's error");
assert.deepEqual(await onKeys(TWO, { first: NO_CREDIT, second: BUSY }), { tried: ["first", "second"], heard: [], end: { threw: BUSY } }, "a backup that is only busy is not a stopped one");
const NO_MODEL = sdk(404, "not_found_error", "model: claude-fixture");
assert.deepEqual(await onKeys(TWO, { first: NO_CREDIT, second: NO_MODEL }), { tried: ["first", "second"], heard: [], end: { threw: NO_CREDIT } }, "a backup that fails for another reason never hides that the first key stopped");
assert.deepEqual(await onKeys({ anthropicKey: "first", backupKey: null }, { first: NO_CREDIT }), { tried: ["first"], heard: [], end: { threw: NO_CREDIT } }, "no backup: as before");
assert.deepEqual(await onKeys({ anthropicKey: null, backupKey: "second" }, { "": NO_CREDIT }), { tried: ["", "second"], heard: ["billing"], end: "by second" }, "no first key: the server's, then the backup");

console.log("dmAiError: all checks passed");
