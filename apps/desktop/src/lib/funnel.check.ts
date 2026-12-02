/*
 * Runnable check: `pnpm --filter @toreroflow/desktop test`.
 * L3 on the desktop: Measure's lead funnel (item 22) sorts the way its
 * headers say and labels views per platform; the funnel and the LinkedIn
 * caption box (item 25) only render for Torerone, the funnel only fetches
 * there, and the box only when LinkedIn is ticked.
 */
declare const process: { cwd(): string };
// @ts-expect-error node's fs is not in this package's browser tsconfig on
// purpose (see motion.check.ts). This file runs under tsx, never in the bundle.
import { readFileSync } from "node:fs";
import { FUNNEL_COLS, nextSort, PHONE_SORTS, perPlatformLine } from "./funnel";

const eq = (a: unknown, b: unknown, what: string) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
};

eq(perPlatformLine({ youtube: 800, instagram: 1200, linkedin: 15_400 }), "LinkedIn 15.4K · Instagram 1.2K · YouTube 800", "per platform, most first");
eq(perPlatformLine({}), "", "nothing yet");
eq(nextSort({ key: "rank", dir: "asc" }, "views"), { key: "views", dir: "desc" }, "a number column starts with the most");
eq(nextSort({ key: "views", dir: "desc" }, "views"), { key: "views", dir: "asc" }, "the same column flips");
eq(nextSort({ key: "views", dir: "desc" }, "title"), { key: "title", dir: "asc" }, "titles start A to Z");
eq(nextSort({ key: "title", dir: "asc" }, "rank"), { key: "rank", dir: "asc" }, "rank starts at 1");
eq(new Set(PHONE_SORTS.map((s) => s.id)).size, PHONE_SORTS.length, "phone sort ids are unique");
for (const s of PHONE_SORTS) if (!FUNNEL_COLS.some((c) => c.key === s.key)) throw new Error(`phone sort ${s.id} has no column`);
eq(PHONE_SORTS[0]!.label, "Most leads", "the phone opens ranked by leads");

// Torerone only: every L3 surface sits behind isOwnBrand (the J1 gate), so other brands render nothing and fetch nothing.
const src = (f: string) => readFileSync(`${process.cwd()}/src/${f}`, "utf8") as string;
if (!/isOwnBrand\(selectedClient\.name\) && <LeadFunnel/.test(src("screens/AnalyticsScreen.tsx"))) throw new Error("Measure's funnel must be Torerone only");
if (!/isOwnBrand\(p\.client\.name\) && <LeadFunnel/.test(src("components/analytics/AnalyticsPhone.tsx"))) throw new Error("the phone funnel must be Torerone only");
const sched = src("modals/ScheduleModal.tsx");
if (!/const liSelected = platforms\.includes\("linkedin"\)/.test(sched)) throw new Error("the LinkedIn box shows only when LinkedIn is ticked");
if (!/\{liSelected && <LinkedInCaption/.test(sched)) throw new Error("the LinkedIn box renders only with LinkedIn ticked");
if (!/uploadAccounts\(selectedClient\)/.test(sched)) throw new Error("LinkedIn reaches the picker only through uploadAccounts (Torerone only, J2)");
if (/linkedin\/upload-check/.test(src("components/analytics/LeadFunnel.tsx"))) throw new Error("the funnel never asks for LinkedIn upload checks");

console.log("funnel.check: all checks passed");
