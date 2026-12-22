// The Instagram adapter's part of the AI Responder, on a faked Graph API: the
// echo field is asked for (A1) and a refusal of it does not lose the other
// fields, an echo reads as our side, and igLastMessage reads one conversation
// as events with the token in the header.
import assert from "node:assert/strict";
import { IG_WEBHOOK_FIELDS, igApiEvents, igLastMessage, igReact, igSubscribe, parseWebhook, partsFromApi, webhookParts } from "./instagram";

type Call = { url: string; auth: string | null };
let calls: Call[] = [];
let answer: (url: string) => { status: number; body: object } = () => ({ status: 200, body: {} });
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
  const { status, body } = answer(url);
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const ME = "17841400000000001";

// 1. A1: the echo field is in the subscription.
assert.ok(IG_WEBHOOK_FIELDS.split(",").includes("message_echoes"), "message_echoes is subscribed");
await igSubscribe("IG-TOKEN");
assert.equal(calls.length, 1);
assert.match(decodeURIComponent(calls[0]!.url), /subscribed_fields=messages,message_echoes,/);
// Meta refuses the field: one more call without it, so the account still gets its messages.
calls = [];
answer = (url) => (decodeURIComponent(url).includes("message_echoes") ? { status: 400, body: { error: { message: "(#100) Param subscribed_fields[1] must be one of {...}", code: 100 } } } : { status: 200, body: { success: true } });
await igSubscribe("IG-TOKEN");
assert.equal(calls.length, 2, "asked again without the refused field");
assert.doesNotMatch(decodeURIComponent(calls[1]!.url), /message_echoes/);
assert.match(decodeURIComponent(calls[1]!.url), /subscribed_fields=messages,messaging_postbacks,/, "the other fields are kept");
// Any other refusal is not swallowed.
answer = () => ({ status: 400, body: { error: { message: "Error validating access token", code: 190 } } });
await assert.rejects(igSubscribe("IG-TOKEN"), /validating access token/);

// 2. An echo is our side talking: the other person is the recipient.
const echo = parseWebhook({ object: "instagram", entry: [{ id: ME, messaging: [{ sender: { id: ME }, recipient: { id: "999" }, timestamp: 1, message: { mid: "mid.e", text: "From my phone", is_echo: true } }] }] });
assert.deepEqual(echo.map((e) => (e.kind === "message" ? [e.direction, e.contactId, e.text] : null)), [["out", "999", "From my phone"]]);

// 3. Messages read back from the API as events: ours are "out", an empty one is dropped.
const api = [
  { id: "mid.3", created_time: "2026-11-27T10:02:00+0000", from: { id: ME }, message: "Come by at 9" },
  { id: "mid.2", created_time: "2026-11-27T10:01:00+0000", from: { id: "999" }, attachments: { data: [{ mime_type: "audio/mp4", video_data: { url: "https://cdn.fbsbx.com/v.mp4" } }] } },
  { id: "mid.1", created_time: "2026-11-27T10:00:00+0000", from: { id: "999" }, message: "  " },
];
const events = igApiEvents(ME, "999", api);
assert.deepEqual(
  events.map((e) => (e.kind === "message" ? [e.mid, e.direction, e.accountId, e.contactId, e.text, e.parts.map((p) => p.type)] : null)),
  [
    ["mid.3", "out", ME, "999", "Come by at 9", []],
    ["mid.2", "in", ME, "999", null, ["audio"]],
  ],
);

// 4. igLastMessage: that one conversation, 20 messages, the token in the header and never in the URL.
calls = [];
answer = () => ({ status: 200, body: { data: [{ id: "conv-a", messages: { data: api } }] } });
const last = await igLastMessage("IG-TOKEN", ME, "999");
assert.equal(last.conversationId, "conv-a");
assert.deepEqual(last.events.map((e) => e.mid), ["mid.3", "mid.2"]);
const read = decodeURIComponent(calls[0]!.url);
assert.match(read, /\/me\/conversations\?platform=instagram&user_id=999&fields=id,messages\.limit\(20\)\{/);
assert.equal(calls[0]!.auth, "Bearer IG-TOKEN");
assert.ok(!calls[0]!.url.includes("IG-TOKEN"), "the token is never in a URL");
// No conversation yet: nothing, not an error.
answer = () => ({ status: 200, body: { data: [] } });
assert.deepEqual(await igLastMessage("IG-TOKEN", ME, "999"), { conversationId: null, events: [] });

// 5. A story reply Instagram does not show says so: it is no emoji. One it does show, or one with a photo, is as before.
const story = { reply_to: { story: { id: "s1", url: "https://cdn.fbsbx.com/s" } } };
assert.deepEqual(
  [webhookParts({ ...story, is_unsupported: true }), webhookParts(story), webhookParts({ ...story, is_unsupported: true, attachments: [{ type: "image", payload: { url: "https://cdn.fbsbx.com/i" } }] }), webhookParts({ is_unsupported: true })].map((ps) => ps.map((p) => p.type)),
  [["story_reply", "unsupported"], ["story_reply"], ["story_reply", "image"], ["unsupported"]],
);
const told = { id: "mid.s", story: { reply_to: { id: "s1" } } };
assert.deepEqual([partsFromApi({ ...told, is_unsupported: true }), partsFromApi({ ...told, is_unsupported: false })].map((ps) => ps.map((p) => p.type)), [["story_reply", "unsupported"], ["story_reply"]]);

// 6. A reaction on their message. A refused emoji becomes the plain heart, and the caller hears which one is there.
const heart = "\u2764\uFE0F";
calls = [];
answer = () => ({ status: 200, body: { recipient_id: "999" } });
assert.equal(await igReact("IG-TOKEN", "999", "mid.1", "\u{1F602}"), "\u{1F602}");
assert.ok(calls[0]!.url.endsWith("/me/messages") && calls[0]!.auth === "Bearer IG-TOKEN");
let tries = 0;
answer = () => (tries++ ? { status: 200, body: {} } : { status: 400, body: { error: { message: "Invalid parameter", code: 100 } } });
assert.deepEqual([await igReact("IG-TOKEN", "999", "mid.1", "\u{1F602}"), tries], [heart, 2]);
tries = 0;
answer = () => (tries++, { status: 400, body: { error: { message: "outside of allowed window", code: 10 } } });
await assert.rejects(igReact("IG-TOKEN", "999", "mid.1", heart), /allowed window/);
assert.equal(tries, 1, "no second try when the window is closed");

console.log("instagram.check: ok");
