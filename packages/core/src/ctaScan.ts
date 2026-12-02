/**
 * The upload-time transcript check (K1): does the video ask viewers to
 * comment a keyword, and which one?
 *
 * Strictly comment-the-word prompts: "comment the word GUIDE", "comment GUIDE
 * below", "drop GUIDE in the comments", "type GUIDE in the comments", "reply
 * with GUIDE in the comments", "write GUIDE below". Anything else is not a
 * keyword CTA and never yields one: "comment below", "comment your thoughts",
 * "leave a comment", "follow for more", "DM me GUIDE", "send me a DM", "link
 * in bio", "subscribe", "like and share". A landing page and its keyword rule
 * are only made from a hit here (or a keyword typed by hand).
 *
 * Pure, so the screen runs it as the transcript is typed and the API runs the
 * same thing before it creates anything.
 */

export interface CtaHit {
  /** Normalized for the rule: upper case, no quotes or punctuation. */
  keyword: string;
  /** As it appears in the transcript. */
  original: string;
  /** The words around the match, for the screen. */
  snippet: string;
  /** Offsets of the whole matched prompt in the transcript. */
  start: number;
  end: number;
  /** Offsets of the keyword itself in the transcript. */
  keywordStart: number;
  keywordEnd: number;
  /** 0..1: "the word", a trailing "below" / "in the comments", quotes or caps all add. */
  confidence: number;
}

export interface CtaScan {
  /** The CTA the rule should use: the strongest, the last one on a tie. Null: none found. */
  best: CtaHit | null;
  /** Every other distinct keyword the transcript asked for, strongest first. */
  alternatives: CtaHit[];
}

/** Words that follow "comment" without being a keyword ("comment below", "comment your thoughts"). */
const NOT_KEYWORDS = new Set(
  (
    "below down up your you you're my our the a an if and or but so because as what which how why when where who whom whose " +
    "with on in at to of for from by about into onto over under this that these those it its it's here there their they them " +
    "he she we i me us is are be was were been am do does did done thoughts thought opinion opinions something anything " +
    "everything nothing section sections comment comments like likes now please more too also guys everyone anyone someone " +
    "all any some one each every back first next last below! not no away again yourself yourselves"
  ).split(/\s+/),
);

const Q_OPEN = `["'\u201C\u2018\u00AB]`;
const Q_CLOSE = `["'\u201D\u2019\u00BB]`;
/** A quoted keyword (up to three words) or one bare token. */
const KW = `(?:${Q_OPEN}(?<qkw>[A-Za-z0-9][A-Za-z0-9_-]*(?: [A-Za-z0-9][A-Za-z0-9_-]*){0,2})${Q_CLOSE}|(?<kw>[A-Za-z0-9][A-Za-z0-9_-]{0,29}))`;
const THE_WORD = `(?<word>the (?:word|keyword|key word|code|phrase|letters?)\\s+)?`;
/** Where the comment goes: "below", "down below", "in the comments", "in the comment section". */
const WHERE = `(?<where>[,.!]?\\s*(?:(?:right |down )?below|(?:in|into|under) (?:the |my )?(?:comments?(?: section)?|comment section)(?: below)?))`;

/**
 * The prompts, each a verb and where the keyword sits. "comment" alone may
 * end the prompt ("comment GUIDE"); every other verb needs the place, because
 * "type GUIDE" or "write GUIDE" alone is not a request to comment.
 */
const PATTERNS: Array<{ re: RegExp; needsWhere: boolean }> = [
  { re: new RegExp(`\\bcomment(?:,)?\\s+${THE_WORD}${KW}${WHERE}?`, "gid"), needsWhere: false },
  { re: new RegExp(`\\b(?:drop|type|write|leave|put)\\s+${THE_WORD}${KW}${WHERE}`, "gid"), needsWhere: true },
  { re: new RegExp(`\\breply(?: with)?\\s+${THE_WORD}${KW}${WHERE}`, "gid"), needsWhere: true },
];

const snippetOf = (text: string, start: number, end: number): string => {
  const s = Math.max(0, text.lastIndexOf(" ", Math.max(0, start - 40)) + 1);
  const eSpace = text.indexOf(" ", Math.min(text.length, end + 40));
  const e = eSpace === -1 ? text.length : eSpace;
  return `${s > 0 ? "..." : ""}${text.slice(s, e).trim()}${e < text.length ? "..." : ""}`;
};

/** Upper case, quotes and trailing punctuation off, single spaces. Empty when it is not a usable keyword. */
export function normalizeKeyword(raw: string): string {
  const k = raw
    .replace(/["'\u201C\u201D\u2018\u2019\u00AB\u00BB]/g, "")
    .replace(/[^A-Za-z0-9_\- ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
  return /^[A-Z0-9][A-Z0-9_-]*(?: [A-Z0-9][A-Z0-9_-]*){0,2}$/.test(k) && k.length <= 40 ? k : "";
}

/** True for a keyword a rule can match on (one to three words, letters, digits, - and _). */
export const isValidKeyword = (raw: string | null | undefined): boolean => !!raw && normalizeKeyword(raw) !== "";

/** Scan a transcript for comment-the-word CTAs. */
export function scanCta(transcript: string | null | undefined): CtaScan {
  const text = transcript ?? "";
  const hits: CtaHit[] = [];
  for (const { re, needsWhere } of PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const g = m.groups ?? {};
      const raw = g.qkw ?? g.kw ?? "";
      const quoted = g.qkw !== undefined;
      // A bare word after "comment" must not be filler ("comment below", "comment if you agree").
      if (!quoted && NOT_KEYWORDS.has(raw.toLowerCase())) continue;
      if (needsWhere && !g.where) continue;
      const keyword = normalizeKeyword(raw);
      if (!keyword) continue;
      const span = m.indices?.groups?.[quoted ? "qkw" : "kw"];
      const keywordStart = span ? span[0] : m.index;
      let confidence = 0.6;
      if (g.word) confidence += 0.2;
      if (g.where) confidence += 0.15;
      if (quoted || (raw.length > 1 && raw === raw.toUpperCase() && /[A-Z]/.test(raw))) confidence += 0.1;
      hits.push({
        keyword,
        original: raw,
        snippet: snippetOf(text, m.index, m.index + m[0].length),
        start: m.index,
        end: m.index + m[0].length,
        keywordStart,
        keywordEnd: keywordStart + raw.length,
        confidence: Math.min(0.99, Math.round(confidence * 100) / 100),
      });
    }
  }
  if (!hits.length) return { best: null, alternatives: [] };
  // Strongest wins; on a tie the later one (a CTA usually closes the video).
  const ranked = [...hits].sort((a, b) => b.confidence - a.confidence || b.start - a.start);
  const best = ranked[0]!;
  const seen = new Set([best.keyword]);
  const alternatives = ranked.filter((h) => (seen.has(h.keyword) ? false : (seen.add(h.keyword), true)));
  return { best, alternatives };
}

/** Plain text from an uploaded .txt, .srt or .vtt transcript: cue numbers, timings, headers and tags dropped. */
export function transcriptFromFile(name: string, content: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext !== "srt" && ext !== "vtt") return content.replace(/\r\n?/g, "\n").trim();
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const l = line.trim();
    if (!l || /^WEBVTT/.test(l) || /^(NOTE|STYLE|REGION)\b/.test(l) || /^\d+$/.test(l) || /-->/.test(l)) continue;
    out.push(l.replace(/<[^>]+>/g, "").replace(/\{\\[^}]*\}/g, ""));
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}

/** The words of a stored transcript ([{ text }] segments from the captions service), joined. */
export function transcriptFromSegments(segments: unknown): string {
  if (!Array.isArray(segments)) return "";
  return segments
    .map((s) => (s && typeof (s as { text?: unknown }).text === "string" ? (s as { text: string }).text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The warning when nothing was found, word for word what the screen and the API say. */
export const NO_CTA_MESSAGE = "No comment keyword found in the transcript. Add a line like 'comment GUIDE below' or type the keyword.";
