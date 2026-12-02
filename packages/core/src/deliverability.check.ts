// L2 (Torerone only): the pure rules behind sender deliverability and the
// lead form upgrades. The fixed "heard about" options and the utm preselect,
// K1's old "Friend / Referral" still accepted, sender address + From name +
// Reply-To with their defaults, the From header, the thank-you next step,
// Verified / Unverified / Unsubscribed, transactional vs marketing sends, the
// SPF / DKIM / DMARC verdicts with the record to add, and the tracked links.
import assert from "node:assert/strict";
import {
  evaluateSenderDns,
  formLinkUrl,
  fromHeaderFor,
  HEARD_ABOUT_OPTIONS,
  heardAboutFromUtm,
  leadMaySend,
  leadsCsv,
  leadState,
  leadSubmitSchema,
  nextStepOf,
  nextStepPairOk,
  senderDomain,
  senderEmailSchema,
  senderOf,
  trackedLinks,
  utmMediumFor,
  type SenderDns,
} from "./index";

// 17. Fixed options, preselected from utm_source.
assert.deepEqual([...HEARD_ABOUT_OPTIONS], ["YouTube", "LinkedIn", "Instagram", "TikTok", "X", "Friend", "Other"]);
assert.equal(heardAboutFromUtm("youtube"), "YouTube");
assert.equal(heardAboutFromUtm(" LinkedIn "), "LinkedIn");
assert.equal(heardAboutFromUtm("twitter"), "X");
assert.equal(heardAboutFromUtm("x"), "X");
assert.equal(heardAboutFromUtm("newsletter"), null);
assert.equal(heardAboutFromUtm(null), null);
const base = { firstName: "Grok", lastName: "Test", email: " TYE@mail.grokbot.com " };
assert.equal(leadSubmitSchema.parse({ ...base, heardAbout: "Friend" }).heardAbout, "Friend");
assert.equal(leadSubmitSchema.parse({ ...base, heardAbout: "Friend / Referral" }).heardAbout, "Friend", "a page loaded before L2 still submits");
assert.equal(leadSubmitSchema.parse({ ...base, heardAbout: "YouTube" }).email, "tye@mail.grokbot.com", "email trimmed and lower case");
assert.equal(leadSubmitSchema.safeParse({ ...base, heardAbout: "Myspace" }).success, false);

// 13. Sender address, From name and Reply-To.
assert.deepEqual(senderOf({}), { email: "tyrone@torerone.com", name: "Tyrone Madison", replyTo: null }, "defaults");
assert.deepEqual(senderOf({ senderEmail: "hello@torerone.com", senderName: "Tyrone at Torerone", replyTo: "tye@mail.grokbot.com" }), { email: "hello@torerone.com", name: "Tyrone at Torerone", replyTo: "tye@mail.grokbot.com" });
assert.equal(senderOf({ senderEmail: "a@torerone.com", replyTo: "a@torerone.com" }).replyTo, null, "Reply-To equal to the sender is no Reply-To");
assert.equal(senderOf({ senderName: "  " }).name, "Tyrone Madison", "blank name falls back");
assert.equal(fromHeaderFor("Tyrone Madison", "tyrone@torerone.com"), '"Tyrone Madison" <tyrone@torerone.com>');
assert.equal(fromHeaderFor('Bad "Name" <x>', "a@b.co"), '"Bad Name x" <a@b.co>', "quotes and brackets cannot break the header");
assert.equal(fromHeaderFor("", "a@b.co"), "a@b.co");
assert.equal(senderEmailSchema.safeParse({ senderName: "Tyrone Madison" }).success, true, "one field at a time");
assert.equal(senderEmailSchema.safeParse({ senderEmail: "tyrone@torerone.com" }).success, true, "a desktop from before L2 still saves");
assert.equal(senderEmailSchema.safeParse({ replyTo: "" }).success, true, "empty Reply-To clears it");
assert.equal(senderEmailSchema.parse({ replyTo: " Tye@Mail.Grokbot.com " }).replyTo, "tye@mail.grokbot.com");
assert.equal(senderEmailSchema.safeParse({ replyTo: "nope" }).success, false);
assert.equal(senderEmailSchema.safeParse({ senderName: "Evil\r\nBcc: x@y.z" }).success, false, "no header injection");
assert.equal(senderEmailSchema.safeParse({ senderName: "x".repeat(81) }).success, false);
assert.equal(senderEmailSchema.safeParse({}).success, false, "nothing to save");
assert.equal(senderEmailSchema.safeParse({ other: 1 }).success, false, "strict");
assert.equal(senderDomain("Tyrone@Torerone.com"), "torerone.com");

// 20. The next step: both halves or neither; hidden when empty.
assert.equal(nextStepPairOk({}), true);
assert.equal(nextStepPairOk({ nextStepLabel: "Book a call", nextStepUrl: "https://torerone.com/#contact" }), true);
assert.equal(nextStepPairOk({ nextStepLabel: "", nextStepUrl: "" }), true, "clear both");
assert.equal(nextStepPairOk({ nextStepLabel: "Book a call" }), false);
assert.equal(nextStepPairOk({ nextStepLabel: "", nextStepUrl: "https://x.co" }), false);
assert.deepEqual(nextStepOf({ nextStepLabel: " Book a call ", nextStepUrl: "https://torerone.com/#contact" }), { label: "Book a call", url: "https://torerone.com/#contact" });
assert.equal(nextStepOf({ nextStepLabel: "Book a call", nextStepUrl: null }), null);
assert.equal(nextStepOf({}), null);

// 16 + 18. Lead state and who may get which email.
assert.equal(leadState({}), "unverified");
assert.equal(leadState({ verifiedAt: new Date() }), "verified");
assert.equal(leadState({ verifiedAt: new Date(), unsubscribedAt: new Date() }), "unsubscribed");
assert.equal(leadMaySend({ unsubscribedAt: new Date() }, "transactional"), true, "the file they asked for still goes");
assert.equal(leadMaySend({ unsubscribedAt: new Date() }, "marketing"), false, "marketing skips unsubscribed leads");
assert.equal(leadMaySend({ unsubscribedAt: null }, "marketing"), true);
const csv = leadsCsv([
  { createdAt: "2026-12-02T10:00:00.000Z", firstName: "Grok", lastName: "Test", email: "tye@mail.grokbot.com", heardAbout: "YouTube", heardAboutOther: null, videoTitle: "V", slug: "v", keyword: "GUIDE", platform: "youtube", utmSource: "youtube", utmMedium: "comment", utmCampaign: "v", utmContent: "GUIDE", referrer: null, emailStatus: "sent", emailError: null, repeat: true, touchCount: 2, lastTouchAt: "2026-12-02T11:00:00.000Z", verifiedAt: "2026-12-02T10:05:00.000Z", unsubscribedAt: null },
]);
assert.ok(csv.split("\r\n")[0]!.endsWith("Status,Submits,Last submit,First touch,Last touch,Last touch utm_source,Last touch utm_medium,Last touch utm_campaign,Last touch utm_content,Contacted,Contacted at"));
// L1: first and last touch (the newest submit when the touches were not loaded) and Contacted, after the L2 columns.
assert.ok(csv.split("\r\n")[1]!.endsWith("yes,Verified,2,2026-12-02T11:00:00.000Z,2026-12-02T10:00:00.000Z,2026-12-02T11:00:00.000Z,youtube,comment,v,GUIDE,,"));

// 11. SPF, DKIM and DMARC verdicts (torerone.com's live answers on 2026-12-02 pass).
const live: SenderDns = {
  domain: "torerone.com",
  spfSend: ["v=spf1 include:amazonses.com ~all"],
  mxSend: ["feedback-smtp.us-east-1.amazonses.com"],
  dkim: ["p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDdKBeRf0z6YVPlMe0FfV8go1vNCSblR0FlLQ7tMQqBlBvPdBGk"],
  dmarc: ["v=DMARC1; p=none;"],
  root: ["zoho-verification=zb93465548.zmverify.zoho.com"],
};
const ok = evaluateSenderDns(live);
assert.deepEqual(ok.map((r) => [r.key, r.ok]), [["spf", true], ["dkim", true], ["dmarc", true]]);
assert.ok(ok.every((r) => r.fix === null));
assert.match(ok[2]!.reason, /p=none/);
const none = evaluateSenderDns({ domain: "example.com", spfSend: [], mxSend: [], dkim: [], dmarc: [], root: [] });
assert.deepEqual(none.map((r) => r.ok), [false, false, false]);
assert.deepEqual(none[0]!.fix, { host: "send.example.com", type: "TXT", value: "v=spf1 include:amazonses.com ~all" });
assert.equal(none[1]!.fix!.host, "resend._domainkey.example.com");
assert.deepEqual(none[2]!.fix, { host: "_dmarc.example.com", type: "TXT", value: "v=DMARC1; p=none;" });
const noMx = evaluateSenderDns({ ...live, mxSend: [] });
assert.equal(noMx[0]!.ok, false);
assert.deepEqual(noMx[0]!.fix, { host: "send.torerone.com", type: "MX", value: "10 feedback-smtp.us-east-1.amazonses.com" });
assert.equal(evaluateSenderDns({ ...live, spfSend: ["v=spf1 include:_spf.google.com ~all"] })[0]!.ok, false, "SPF without the provider's include fails");
assert.equal(evaluateSenderDns({ ...live, dmarc: ["v=DMARC1; rua=mailto:x@y.z"] })[2]!.ok, false, "DMARC without a policy fails");
assert.match(evaluateSenderDns({ ...live, dmarc: ["v=DMARC1; p=reject"] })[2]!.reason, /p=reject/);
assert.equal(evaluateSenderDns({ ...live, dkim: ["v=DKIM1; k=rsa; p="] })[1]!.ok, false, "an empty DKIM key fails");

// 14. Every tracked link carries source, medium, campaign and content.
assert.equal(utmMediumFor("instagram"), "dm");
assert.equal(utmMediumFor("x"), "dm");
assert.equal(utmMediumFor("youtube"), "comment");
assert.equal(utmMediumFor("tiktok"), "comment");
assert.equal(formLinkUrl("https://torerone.com", "free-guide", { keyword: "GUIDE", platform: "youtube", medium: "comment" }), "https://torerone.com/v/free-guide?kw=GUIDE&utm_source=youtube&utm_medium=comment&utm_campaign=free-guide&utm_content=GUIDE");
const links = trackedLinks("https://torerone.com", "free-guide", "GUIDE")!;
assert.deepEqual(Object.keys(links), ["youtube", "instagram", "tiktok", "x", "linkedin"]);
for (const [src, url] of Object.entries(links)) {
  const q = new URL(url).searchParams;
  assert.equal(q.get("utm_source"), src);
  assert.equal(q.get("utm_medium"), utmMediumFor(src));
  assert.equal(q.get("utm_campaign"), "free-guide");
  assert.equal(q.get("utm_content"), "GUIDE");
  assert.equal(q.get("kw"), "GUIDE", "kw kept for the page's keyword line");
}
assert.equal(new URL(trackedLinks("https://torerone.com", "p", null)!.youtube).searchParams.has("utm_content"), false, "no keyword, no utm_content");
assert.equal(trackedLinks("https://torerone.com", "Bad Slug", "X"), null);

console.log("deliverability.check: ok");
