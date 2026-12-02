// Landing pages and leads (K1): the shared rules.
import assert from "node:assert/strict";
import {
  csvCell,
  fieldErrors,
  fileSizeLabel,
  hasFormLink,
  HEARD_ABOUT_OPTIONS,
  leadPlatform,
  leadsCsv,
  leadSubmitSchema,
  senderEmailSchema,
  slugify,
  type LeadRow,
} from "./landing";
import { formLinkUrl as landingUrl, isLandingSlug, isOwnBrand } from "./triggers";

// Torerone only.
for (const n of ["Torerone", "torerone", "  TORERONE "]) assert.equal(isOwnBrand(n), true, n);
for (const n of ["Dud Rents", "Caleb", "Jacoby", "Dudley", "Torerone LLC", "", null]) assert.equal(isOwnBrand(n), false, String(n));

// Slugs.
assert.equal(slugify("How I Run a 50-Video System"), "how-i-run-a-50-video-system");
assert.equal(slugify("  Café   déjà vu!! "), "cafe-deja-vu");
assert.equal(slugify("!!!"), "video");
assert.ok(slugify("x".repeat(200)).length <= 60);
assert.equal(isLandingSlug("ai-content-system"), true);
for (const bad of ["AI", "a--b", "-a", "a b", "", "a/b"]) assert.equal(isLandingSlug(bad), false, bad);

// The DM link: torerone.com, never the API host, with the tracking the leads read.
assert.equal(
  landingUrl("https://torerone.com", "ai-content-system", { keyword: "SYSTEM", platform: "instagram" }),
  "https://torerone.com/v/ai-content-system?kw=SYSTEM&utm_source=instagram&utm_medium=dm&utm_campaign=ai-content-system&utm_content=SYSTEM",
);
assert.equal(landingUrl("", "k1-live-test"), "https://torerone.com/v/k1-live-test");
assert.equal(landingUrl("https://torerone.com/", "x", { platform: "youtube", medium: "comment" }), "https://torerone.com/v/x?utm_source=youtube&utm_medium=comment&utm_campaign=x");
assert.equal(landingUrl("https://torerone.com", "Bad Slug"), null);

// Platforms from the link.
assert.equal(leadPlatform("TikTok", null), "tiktok");
assert.equal(leadPlatform(null, "instagram"), "instagram");
assert.equal(leadPlatform("", "twitter"), "x");
assert.equal(leadPlatform("nope", "newsletter"), null);

// The four fields.
const ok = { firstName: " Jordan ", lastName: "Rivera", email: " Jordan@Example.com ", heardAbout: "Instagram" };
{
  const r = leadSubmitSchema.parse(ok);
  assert.equal(r.firstName, "Jordan");
  assert.equal(r.email, "jordan@example.com");
}
assert.deepEqual([...HEARD_ABOUT_OPTIONS], ["YouTube", "LinkedIn", "Instagram", "TikTok", "X", "Friend", "Other"]);
{
  const bad = leadSubmitSchema.safeParse({ ...ok, heardAbout: "Other" });
  assert.equal(bad.success, false);
  assert.deepEqual(fieldErrors(bad.success ? (null as never) : bad.error), { heardAboutOther: "Tell me where you heard about me" });
  assert.equal(leadSubmitSchema.safeParse({ ...ok, heardAbout: "Other", heardAboutOther: "live test" }).success, true);
}
{
  const bad = leadSubmitSchema.safeParse({ firstName: "", email: "nope", heardAbout: "Myspace" });
  assert.equal(bad.success, false);
  const f = fieldErrors(bad.success ? (null as never) : bad.error);
  assert.equal(f.firstName, "Enter your first name");
  assert.equal(f.lastName, "Enter your last name");
  assert.equal(f.email, "Enter a valid email");
  assert.equal(f.heardAbout, "Pick how you heard about me");
}
assert.equal(leadSubmitSchema.safeParse({ ...ok, firstName: "a".repeat(81) }).success, false);

// Sender setting.
assert.equal(senderEmailSchema.parse({ senderEmail: " Tyrone@Torerone.com " }).senderEmail, "tyrone@torerone.com");
assert.equal(senderEmailSchema.safeParse({ senderEmail: "not an email" }).success, false);

// CSV: quoting and formula neutralising.
assert.equal(csvCell('a "b", c'), '"a ""b"", c"');
assert.equal(csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
assert.equal(csvCell("+1 555"), "'+1 555");
assert.equal(csvCell(null), "");
const row: LeadRow = {
  createdAt: new Date("2026-12-02T08:00:00Z"),
  firstName: "Grok",
  lastName: "Test",
  email: "tye@mail.grokbot.com",
  heardAbout: "Other",
  heardAboutOther: "live, test",
  videoTitle: "Toreroflow landing page test",
  slug: "k1-live-test",
  keyword: "TEST",
  platform: "instagram",
  utmSource: "instagram",
  utmMedium: "dm",
  utmCampaign: "k1-live-test",
  utmContent: null,
  referrer: null,
  emailStatus: "skipped_no_file",
  emailError: null,
  repeat: true,
};
const csv = leadsCsv([row]);
const lines = csv.split("\r\n");
assert.equal(lines[0]!.startsWith("Date,First name,Last name,Email,How they heard,Other,Video"), true);
assert.equal(lines[1], '2026-12-02T08:00:00.000Z,Grok,Test,tye@mail.grokbot.com,Other,"live, test",Toreroflow landing page test,k1-live-test,TEST,instagram,instagram,dm,k1-live-test,,,No file attached,,yes,Unverified,1,,2026-12-02T08:00:00.000Z,2026-12-02T08:00:00.000Z,instagram,dm,k1-live-test,,,');
assert.equal(lines[2], "");

assert.equal(fileSizeLabel(2.4 * 1024 * 1024), "2.4 MB");
assert.equal(fileSizeLabel(820 * 1024), "820 KB");
assert.equal(fileSizeLabel(0), "");

assert.equal(hasFormLink("Here: {form_link}", null), true);
assert.equal(hasFormLink("Here: https://torerone.com/v/abc?kw=X", "https://torerone.com/v/abc?kw=X&utm_medium=dm"), true);
assert.equal(hasFormLink("No link here", "https://torerone.com/v/abc"), false);

console.log("landing.check: ok");
