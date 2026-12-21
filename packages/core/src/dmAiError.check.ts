import assert from "node:assert/strict";
import { DM_AI_ERROR_TEXT, dmAiErrorKind, dmAiErrorStops } from "./dmAiError";

/** An error in the shape the Claude SDK throws: status, the parsed body under `error`, and a message that repeats the body. */
const sdk = (status: number, type: string, message: string, details?: { error_code: string }) => ({
  status,
  error: { type: "error", error: { type, message, ...(details ? { details } : {}) }, request_id: "req_fixture" },
  message: `${status} ${JSON.stringify({ type: "error", error: { type, message } })}`,
});

assert.equal(dmAiErrorKind(sdk(401, "authentication_error", "invalid x-api-key")), "key");
assert.equal(dmAiErrorKind(sdk(403, "permission_error", "Your API key does not have permission")), "key");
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

console.log("dmAiError: all checks passed");
