/*
 * Runnable check: `pnpm --filter @toreroflow/desktop test`.
 * Every rule in styles/mobile.css and styles/mobile/*.css sits inside the one
 * phone media query, so wider windows (and the desktop app) never see a phone
 * style.
 */
declare const process: { cwd(): string };
// @ts-expect-error node's fs is not in this package's browser tsconfig on
// purpose (see motion.check.ts). This file runs under tsx, never in the bundle.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { PHONE_MAX, PHONE_QUERY } from "./phone";
import { initials } from "./avatar";

const dir = `${process.cwd()}/src/styles/mobile`;
const files = [
  `${process.cwd()}/src/styles/mobile.css`,
  ...(existsSync(dir) ? (readdirSync(dir) as string[]).filter((f) => f.endsWith(".css")).map((f) => `${dir}/${f}`) : []),
];
const read = (file: string) => (readFileSync(file, "utf8") as string).replace(/\/\*[\s\S]*?\*\//g, "");
const sheets = new Map<string, string>();
for (const file of files) {
  const name = file.slice(file.indexOf("src/"));
  const css = read(file);
  sheets.set(name, css);
  const queries = css.match(/@media[^{]*/g) ?? [];
  if (!queries.length) throw new Error(`${name} has no media query`);
  for (const q of queries) {
    if (!q.includes(`max-width:${PHONE_MAX}px`) && !q.includes(`max-width: ${PHONE_MAX}px`))
      throw new Error(`${name} query is not the phone breakpoint: ${q.trim()}`);
  }
  // Nothing outside a query: strip every top-level @media block and expect only whitespace.
  let depth = 0;
  let outside = "";
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (depth === 0) outside += ch;
  }
  if (outside.replace(/@media[^{]*/g, "").trim()) throw new Error(`${name} has rules outside the phone query: ${outside.trim().slice(0, 80)}`);
}
if (PHONE_QUERY !== `(max-width: ${PHONE_MAX}px)`) throw new Error("PHONE_QUERY drifted from PHONE_MAX");

// The post details card on phones (Change all dates, per-account times, the date sheet):
// 44px tap targets with 8px between them, 16px inputs (no iOS zoom on focus), the bulk
// panel in one column with Apply full width and clear of the sticky footer. Measured at
// 320, 360 and 390 wide when this was pinned; these keep the rules from drifting.
const decl = (file: string, selector: string, prop: string) => {
  const css = sheets.get(file);
  if (!css) throw new Error(`${file} is not a phone stylesheet`);
  const at = css.search(new RegExp(`(?<=(?:^|[{}])\\s*)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\{`));
  if (at < 0) throw new Error(`${file} has no rule for ${selector}`);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  const m = body.match(new RegExp(`(?:^|;)\\s*${prop}:([^;]+)`));
  if (!m) throw new Error(`${file} ${selector} sets no ${prop}`);
  return m[1]!.replace(/\s*!important/, "").trim();
};
const atLeast = (file: string, selector: string, prop: string, min: number) => {
  const v = decl(file, selector, prop);
  if (!(parseFloat(v) >= min)) throw new Error(`${file} ${selector} ${prop} is ${v}, want at least ${min}px`);
};
const CAL = "src/styles/mobile/calendar.css";
const MOB = "src/styles/mobile.css";
for (const sel of [".mb-dtday", ".mb-wheel button"]) for (const prop of ["height", "min-height"]) atLeast(CAL, sel, prop, 44);
atLeast(CAL, ".mb-dttime .mb-chip", "height", 44);
for (const sel of [".mb-dtgrid", ".mb-wheel", ".mb-dtwheels"]) atLeast(CAL, sel, "gap", 8);
atLeast(MOB, ".mb-btn", "min-height", 44);
atLeast(MOB, ".mb-btn.sm", "min-height", 44);
atLeast(MOB, ".mb-input", "min-height", 44);
atLeast(MOB, ".mb-input", "font-size", 16);
const mob = sheets.get(MOB)!;
if (!/\.overlay :is\(button,[^{]*\{min-height:44px;min-width:44px\}/.test(mob)) throw new Error(`${MOB} lost the 44px rule for every control in a sheet`);
if (!/\.overlay :is\(input[^{]*\{min-height:44px;font-size:16px\}/.test(mob)) throw new Error(`${MOB} lost the 16px rule for every input in a sheet`);
for (const sel of [".mb-bulk .pdbulk-fields", ".mb-bulk .pdbulk-acts"])
  if (decl(CAL, sel, "flex-direction") !== "column") throw new Error(`${CAL} ${sel} must stack in one column on phones`);
if (decl(CAL, ".mb-bulk .pdbulk-acts>.mb-btn", "width") !== "100%") throw new Error(`${CAL} the bulk panel buttons must be full width on phones`);
if (!decl(CAL, ".mb-bulk .pdbulk-acts>.mb-btn.pri", "scroll-margin-bottom").includes("--mb-safe-b"))
  throw new Error(`${CAL} Apply must scroll clear of the sticky footer and the home indicator`);
// Coral stays on the primary action: no calendar rule may repaint every .mb-btn under a
// parent (that outranks .mb-btn.pri, as the first 0.3.76 Cancel fill did to Apply).
for (const m of sheets.get(CAL)!.matchAll(/([^{}]+)\{([^}]*)\}/g))
  for (const sel of m[1]!.split(",").map((s) => s.trim()))
    if (/\s|>/.test(sel) && /\.mb-btn$/.test(sel) && /(^|;)\s*background\s*:/.test(m[2]!))
      throw new Error(`${CAL} ${sel} paints every button under it, the coral Apply too: add :not(.pri)`);
// LinkedIn in the post details (J2): 44px targets, a 16px input, wrapping actions, and
// no rule that paints every button (Confirm match stays coral).
const LI = "src/styles/mobile/linkedin.css";
atLeast(LI, ".mb-li-acts>.mb-btn", "min-height", 44);
atLeast(LI, ".mb-li-add", "min-height", 44);
atLeast(LI, ".mb-li .mb-input", "font-size", 16);
atLeast(LI, ".mb-li .mb-input", "min-height", 44);
if (decl(LI, ".mb-li-acts", "flex-wrap") !== "wrap") throw new Error(`${LI} the LinkedIn actions must wrap at 360px`);
for (const m of sheets.get(LI)!.matchAll(/([^{}]+){([^}]*)}/g))
  for (const sel of m[1]!.split(",").map((s) => s.trim()))
    if (/s|>/.test(sel) && /.mb-btn$/.test(sel) && /(^|;)s*backgrounds*:/.test(m[2]!))
      throw new Error(`${LI} ${sel} paints every button under it, the coral Confirm match too`);
// L3: LinkedIn's caption box is a 16px input; Measure's funnel cards use a 16px select
// at least 44px tall and a three column grid that cannot widen a 360px screen.
atLeast(LI, ".liopts .li-cap", "font-size", 16);
const FUN = "src/styles/mobile/funnel.css";
atLeast(FUN, ".lf-select", "font-size", 16);
atLeast(FUN, ".lf-select", "min-height", 44);
atLeast(FUN, ".lf-ph .lf-empty .mb-btn", "min-height", 44);
if (decl(FUN, ".lf-stats", "grid-template-columns") !== "repeat(3,minmax(0,1fr))") throw new Error(`${FUN} the funnel numbers must stay three shrinkable columns`);
for (const sel of [".lf-ph", ".lf-cards", ".lf-card", ".lf-ch"]) if (decl(FUN, sel, "min-width") !== "0") throw new Error(`${FUN} ${sel} must be able to shrink (min-width:0)`);
// Phone-only classes never style the desktop card.
const desktopCss = read(`${process.cwd()}/src/styles.css`);
for (const cls of [".mb-bulk", ".mb-dtday", ".mb-wheel", ".mb-dtgrid", ".mb-li"])
  if (desktopCss.includes(cls)) throw new Error(`styles.css styles ${cls}, a phone-only class: keep it inside the phone query`);
// Phone avatars show at most two initials, so the text fits the circle.
for (const [name, want] of [["Northwind Studio", "NS"], ["acme", "A"], ["Lumen Fitness Club", "LF"], ["  ", "?"]] as const)
  if (initials(name) !== want) throw new Error(`initials(${JSON.stringify(name)}) is ${initials(name)}, want ${want}`);
console.log(`phone: all checks passed (${files.length} stylesheets)`);
