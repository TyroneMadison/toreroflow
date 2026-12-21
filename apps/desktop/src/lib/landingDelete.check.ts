/*
 * Runnable check (LD1): the landing page card's Delete, its confirmation, the
 * connected calendar video and the Workflows bottom padding. The words and
 * rules are pure (landing.ts); the card's wiring is read from its source, the
 * way phone.check.ts reads the stylesheets. Runs under tsx, never in the bundle.
 */
declare const process: { cwd(): string };
// @ts-expect-error node's fs is not in this package's browser tsconfig on
// purpose (see motion.check.ts). This file runs under tsx, never in the bundle.
import { readFileSync } from "node:fs";
import { deleteSummary, pageAddress, videoChip, type LinkedVideo } from "./landing";

function eq(a: unknown, b: unknown, m: string) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}\n  expected: ${JSON.stringify(b)}\n  actual:   ${JSON.stringify(a)}`);
}
function ok(c: unknown, m: string) {
  if (!c) throw new Error(m);
}
// A Windows checkout holds CRLF line ends: the checks below match on "\n".
const src = (f: string) => (readFileSync(`${process.cwd()}/src/${f}`, "utf8") as string).replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");

// The page's address in the confirmation: torerone.com/v/<slug>, no scheme, no tracking.
eq(pageAddress({ slug: "studio-tour", formLink: "https://torerone.com/v/studio-tour" }), "torerone.com/v/studio-tour", "from the form link");
eq(pageAddress({ slug: "studio-tour", formLink: "https://torerone.com/v/studio-tour?utm_source=x" }), "torerone.com/v/studio-tour", "tracking dropped");
eq(pageAddress({ slug: "studio-tour", formLink: null }), "torerone.com/v/studio-tour", "no base set: the default host");

// What the confirmation says goes with the page.
const base = { slug: "studio-tour", formLink: "https://torerone.com/v/studio-tour", file: null, leads: 0, calendarPostId: null };
eq(deleteSummary(base), ['torerone.com/v/studio-tour stops working for good. Anyone with the link sees "not found".', "It has no leads yet.", "Its page views are removed."], "bare page");
const full = deleteSummary({ ...base, file: { name: "guide.pdf", size: 1, sizeLabel: "1 B", type: "application/pdf", url: null }, leads: 3, calendarPostId: "p1" });
ok(full.includes("The attached file guide.pdf is deleted from storage."), "the file is named");
ok(full.includes("Its 3 leads stay in Leads and the CSV, under this page's name."), "leads stay");
ok(full.includes("Keyword rules on this video that send {form_link} are paused."), "rules paused");
ok(deleteSummary({ ...base, leads: 1 }).includes("Its 1 lead stays in Leads and the CSV, under this page's name."), "one lead");

// The connected video's status chip and date.
const v = (status: string, extra: Partial<LinkedVideo> = {}): LinkedVideo => ({ id: "p", title: "T", thumbUrl: null, status, scheduledAt: "2026-12-09T15:00:00.000Z", publishedAt: null, platforms: [], ...extra });
const iso = (s: string) => s;
eq(videoChip(v("scheduled"), iso), { label: "Scheduled", tone: "info", date: "2026-12-09T15:00:00.000Z" }, "scheduled: its time");
eq(videoChip(v("posted", { publishedAt: "2026-12-03T12:00:00.000Z" }), iso), { label: "Posted", tone: "ok", date: "2026-12-03T12:00:00.000Z" }, "posted: when it went out");
eq(videoChip(v("draft", { scheduledAt: null }), iso), { label: "Draft", tone: "", date: null }, "draft: no date");
eq(videoChip(v("failed"), iso).tone, "bad", "failed is red");

// The card: no On/Off switch left; Delete opens the confirmation; only the confirm calls the API.
const card = src("components/landing/LandingPages.tsx");
ok(!/\bSwitch\b/.test(card), "the On/Off switch is gone from the card");
ok(!/enabled\s*}\s*\)/.test(card) && !card.includes("{ enabled }"), "the card never PATCHes enabled");
ok(card.includes('data-testid="landing-page-delete"') && card.includes("onClick={() => setDeleting(p)}"), "Delete opens the confirmation, nothing else");
ok(/\{!viewer && \(\s*<button type="button" className="lp-del"/.test(card), "viewers get no Delete");
ok((card.match(/api\.del\(/g) ?? []).length === 1 && /const confirm = async \(\) => \{\s*if \(busy\) return;/.test(card), "one DELETE call, guarded against a double press");
ok(card.includes("api.del(`/clients/${clientId}/landing-pages/${page.id}`)"), "it deletes the page route");
ok(card.includes('onClick={() => void confirm()}') && card.includes('data-testid="landing.delete.confirm"'), "only the confirm button calls it");
ok(/ref=\{cancel\}[^>]*data-testid="landing\.delete\.cancel"/.test(card) && card.includes("cancel.current?.focus()"), "Cancel has the focus");
ok(card.includes('e.key !== "Tab"') && card.includes("first.focus()") && card.includes("last.focus()"), "Tab stays inside");
ok(card.includes("<b>{page.title}</b>") && card.includes("<span>{pageAddress(page)}</span>"), "names the title and torerone.com/v/<slug>");
ok(card.includes("Deleting is permanent. It cannot be undone."), "says it is permanent");
ok(card.includes('{busy ? "Deleting..." : "Delete for good"}') && card.includes('data-testid="landing.delete.error"'), "pending and error states");
ok(card.includes("setPages((ps) => (ps ?? []).filter((x) => x.id !== p.id))") && card.includes("toast.success("), "removed from the list with a toast");
ok(card.includes("err.status === 404) return onDeleted(page)"), "already deleted elsewhere: gone from the list too");
// The connected video, both states, not tappable.
ok(card.includes("<ConnectedVideo page={p} />") && card.includes("Not linked to a calendar video"), "the connected video block and its unlinked state");
ok(/function ConnectedVideo[\s\S]*?\n}\n/.exec(card)?.[0].match(/<a |onClick|href=/) === null, "the video block is not a link (no route to one calendar post)");
// The file buttons still only touch the file.
const file = src("components/landing/FileRow.tsx");
ok(file.includes("api.del<{ page: LandingPage }>(`/clients/${clientId}/landing-pages/${page.id}/file`)") && !/landing-pages\/\$\{page\.id\}`\)/.test(file), "Remove deletes the file, never the page");
ok(file.includes("landing.file.${page.id}.attach") && file.includes("landing.file.${page.id}.remove"), "Replace and Remove are still there");

// Styles: danger red, never coral; 44px on the phone; the Workflows padding clears the dock.
const css = src("components/landing/landing.css");
const del = css.match(/\.lp-del\{[^}]*\}/)?.[0] ?? "";
ok(del.includes("var(--ibx-bad") && !/accent|#FA614B/i.test(del), "Delete is the danger red, not coral");
ok(/\.au-hbtn\.lp-danger\{[^}]*var\(--ibx-bad/.test(css), "the confirm button is red");
ok(/\.lp-prow\{position:relative;/.test(css), "the card holds its hidden labels (no document scroll)");
const phone = src("styles/mobile/landing.css");
ok(/\.lp-pages\.ph \.lp-del\{min-height:44px;min-width:44px;/.test(phone), "Delete is a 44px target on the phone");
const frame = src("styles/frame.css");
ok(frame.includes(":root{--dock-h:72px;--dock-gap:26px}") && frame.includes("bottom:var(--dock-gap)") && frame.includes("height:var(--dock-h)"), "the dock reads its tokens");
ok(frame.includes('.main>.screen.active[data-screen="workflows"]{flex:1 0 auto}'), "the Workflows screen grows with its content");
ok(frame.includes('.main:has(>.screen.active[data-screen="workflows"]){padding-bottom:calc(var(--dock-h) + var(--dock-gap) + 24px + env(safe-area-inset-bottom,0px))}'), "dock + gap + 24px + safe area under the last card");
ok(/@media \(min-width:769px\)\{\s*\.main>\.screen\.active\[data-screen="workflows"\]/.test(frame), "desktop and web only: the phone's tab bar is not over the page");

console.log("landingDelete.check: ok");
