/**
 * Strip the tells that make writing look machine made.
 *
 * The prompt asks for none of this, but a prompt is a request, not a
 * guarantee: one run in ten still comes back with an em dash. These
 * documents go to clients under Tyrone's name, so the rule is enforced in
 * code where it cannot be talked out of.
 */

/** Characters replaced with plain equivalents, in the order applied. */
const SUBSTITUTIONS: Array<[RegExp, string]> = [
  // Em and en dashes. Spaced, they were joining clauses, so a comma reads
  // the way a person would have written it. Unspaced between digits or
  // words they were standing in for a range or a join, so a hyphen fits.
  [/\s+[—–]\s+/g, ", "],
  [/[—–]/g, "-"],
  // Arrows of every common shape, including the ASCII ones people type.
  [/\s*(?:[←-⇿⟰-⟿⤀-⥿]|-{1,2}>|<-{1,2}|=>)\s*/g, " to "],
  // Smart quotes and ellipsis, same family of problem.
  [/[‘’‛]/g, "'"],
  [/[“”‟]/g, '"'],
  [/…/g, "..."],
  // Non-breaking and hair spaces read as normal spaces on a printed page.
  [/[   ]/g, " "],
];

/**
 * Plain, sendable prose: no em dashes, no arrows, no smart punctuation.
 *
 * Whitespace is tidied last, because the substitutions above can leave
 * doubles behind (" to " next to an existing space).
 */
export function toPlainText(value: string): string {
  let out = value;
  for (const [pattern, replacement] of SUBSTITUTIONS) out = out.replace(pattern, replacement);
  return out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,.;:!?])/g, "$1")
    .replace(/,\s*,/g, ",")
    .trim();
}

/**
 * True when a string still carries anything this module exists to remove.
 *
 * Used by the check, and worth keeping exported: it is the cheapest way for
 * a future caller to assert that something is safe to send.
 */
export function hasMachineTells(value: string): boolean {
  return /[—–‘’“”…←-⇿]|--?>|<--?|=>/.test(value);
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', mdash: ", ", ndash: "-", hellip: "...",
};
const HTML_HIDDEN = "script|style|noscript|template|svg|head|iframe|object|select|textarea";
const HTML_BLOCKS = "p|div|section|article|header|footer|main|nav|aside|ul|ol|dl|table|h[1-6]|hr|blockquote|pre|figcaption|form";
const HTML_LINES = "br|li|tr|dd|dt";

/**
 * A web page (or an .html file) as the words a person reads on it: no
 * scripts, styles, markup or comments, a blank line between blocks and one
 * line for each list item or table row. The result is text for a model to
 * read as data, so nothing in it is run, loaded or followed, and a page that
 * is not really HTML comes back as its own text.
 *
 * Every pattern here is linear in the page: a tag or a comment that never
 * closes is cut to the end, and a lone "<" matches nothing, so a hostile
 * page cannot make this slow.
 */
// ponytail: patterns, not a parser. A ">" inside an attribute leaves a scrap of that attribute in the text,
// and text hidden with CSS is kept. A real HTML parser when a site reads badly because of either.
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(new RegExp(`<(${HTML_HIDDEN})\\b[\\s\\S]*?(?:</\\1\\s*>|$)`, "gi"), " ")
    .replace(new RegExp(`</?(?:${HTML_BLOCKS})\\b[^<>]*>`, "gi"), "\n\n")
    .replace(new RegExp(`<(?:${HTML_LINES})\\b[^<>]*>`, "gi"), "\n")
    .replace(/<[^<>]*>/g, " ")
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, dec?: string, hex?: string, name?: string) => {
      if (name) return HTML_ENTITIES[name.toLowerCase()] ?? whole;
      const code = dec ? Number(dec) : parseInt(hex!, 16);
      return code > 31 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : " ";
    })
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
