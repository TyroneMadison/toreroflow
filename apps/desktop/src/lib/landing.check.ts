// K1 on screen: who sees the landing page features, when the one-click button
// is on and why not, the snippet highlight and the scheduled-post lookup.
import { scanCta } from "@toreroflow/core";
import { COPY_SOURCES, copyLinkFor, trackedFromBare, defaultCopySource, deliveryLabel, emailPill, heardLabel, leadStatePill, leadsPath, leadsQuery, activeFilters, oneClickGate, postIdForAsset, showLanding, snippetParts, submitsLabel } from "./landing";

function eq(a: unknown, b: unknown, m: string) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}\n  expected: ${JSON.stringify(b)}\n  actual:   ${JSON.stringify(a)}`);
}

// Torerone only: every other brand gets no K1 surface at all (upload check, button, Workflows card, Leads, sender setting).
eq(showLanding({ name: "Torerone" }), true, "Torerone sees it");
for (const name of ["Dud Rents", "Caleb", "Jacoby", "Dudley", "Torerone LLC", ""]) eq(showLanding({ name }), false, `${name || "(blank)"} does not`);
eq(showLanding(null), false, "no brand selected");

// The button.
const found = scanCta("If you want the playbook, comment the word SYSTEM below. Or comment GUIDE.");
eq(oneClickGate(found, { keyword: "SYSTEM", manual: false }), { enabled: true, reason: null }, "detected keyword enables it");
eq(oneClickGate(found, { keyword: "guide", manual: false }), { enabled: true, reason: null }, "an alternative from the transcript is fine");
eq(oneClickGate(found, { keyword: "OTHER", manual: false }).enabled, false, "a keyword the video does not ask for needs the explicit choice");
eq(oneClickGate(found, { keyword: "OTHER", manual: true }).enabled, true, "typed by hand, explicitly");
for (const t of ["Follow for more.", "DM me GUIDE.", "Send me a DM.", "Check the link in my bio.", "Subscribe and like.", ""]) {
  const g = oneClickGate(scanCta(t), { keyword: "", manual: false });
  eq(g.enabled, false, `no CTA keeps it off: ${t || "(empty)"}`);
  eq(g.reason, "No comment keyword found in the transcript. Add a line like 'comment GUIDE below' or type the keyword.", "the reason shown next to it");
}
eq(oneClickGate(scanCta("Follow for more."), { keyword: "", manual: true }).enabled, false, "manual with nothing typed stays off");
eq(oneClickGate(scanCta("Follow for more."), { keyword: "Guide", manual: true }).enabled, true, "manual with a keyword turns on");

// The highlight marks the keyword inside the prompt, not an earlier mention.
{
  const hit = scanCta("System is everything. So comment SYSTEM below.").best!;
  const parts = snippetParts(hit);
  eq(parts.filter((p) => p.mark).map((p) => p.text), ["SYSTEM"], "one marked part");
  eq(parts.map((p) => p.text).join(""), hit.snippet, "nothing lost");
  const marked = parts.findIndex((p) => p.mark);
  eq(parts[marked - 1]!.text.endsWith("comment "), true, "the mark is the one after the verb");
}

// The scheduled post for an uploaded video.
eq(postIdForAsset([{ postId: "p1", mediaAssetId: "a1", scheduledAt: null }, { postId: "p2", mediaAssetId: "a2", scheduledAt: null }], "a2"), "p2", "found");
eq(postIdForAsset([], "a2"), null, "not scheduled yet");

eq(emailPill("sent"), { label: "Sent", tone: "ok" }, "sent pill");
eq(emailPill("not_configured").label, "Email not set up", "not configured pill");
eq(heardLabel({ heardAbout: "Other", heardAboutOther: "a podcast" }), "Other: a podcast", "Other shows its text");
eq(leadsPath("lp 1"), "/create/workflows/automations/leads?page=lp%201", "leads link");

// L2: lead state pill, delivery words, submits, and the Copy source picker.
eq(leadStatePill({ state: "verified" }).label, "Verified", "verified pill");
eq(leadStatePill({ state: "unsubscribed" }).label, "Unsubscribed", "unsubscribed pill");
eq(leadStatePill({}).label, "Unverified", "no state yet: unverified");
eq(deliveryLabel("complained"), "Marked as spam", "complaint in words");
eq(deliveryLabel(null), null, "nothing reported yet");
eq(submitsLabel(1), "1 submit", "one submit");
eq(submitsLabel(3), "3 submits", "three submits");
eq(COPY_SOURCES.map((c) => c.id).join(","), "youtube,instagram,tiktok,x,linkedin", "copy sources");
eq(defaultCopySource(["tiktok", "instagram"]), "tiktok", "first platform switched on");
eq(defaultCopySource([]), "youtube", "none on: YouTube");
eq(copyLinkFor({ youtube: "https://torerone.com/v/a?utm_source=youtube" }, "youtube", "https://torerone.com/v/a"), "https://torerone.com/v/a?utm_source=youtube", "tracked link for the source");
eq(copyLinkFor(null, "youtube", "https://torerone.com/v/a"), "https://torerone.com/v/a", "an older API without tracked links: the bare link");

eq(trackedFromBare("https://torerone.com/v/free-guide", "youtube", "guide"), "https://torerone.com/v/free-guide?kw=GUIDE&utm_source=youtube&utm_medium=comment&utm_campaign=free-guide&utm_content=GUIDE", "entry Copy follows the typed keyword");
eq(trackedFromBare("https://torerone.com/v/free-guide", "instagram", ""), "https://torerone.com/v/free-guide?utm_source=instagram&utm_medium=dm&utm_campaign=free-guide", "no keyword typed yet");
eq(trackedFromBare(null, "x", "A"), null, "no landing page, no link");

// L1: the Leads filters as the query, and the phone Filters count.
eq(leadsQuery({ pageId: "p1", keyword: "", source: "youtube", heard: "Friend" }), "?pageId=p1&source=youtube&heard=Friend", "filters in the query");
eq(leadsQuery({}), "", "no filters, no query");
eq(leadsQuery({ heard: "A & B" }), "?heard=A+%26+B", "escaped");
eq(activeFilters({ pageId: "", keyword: "X", source: "youtube", heard: undefined }), 2, "two filters set");

console.log("landing.check: ok");
