// The upload-time transcript CTA scanner (K1): comment-the-word prompts only.
import assert from "node:assert/strict";
import { isValidKeyword, normalizeKeyword, NO_CTA_MESSAGE, scanCta, transcriptFromFile, transcriptFromSegments } from "./ctaScan";

const kw = (t: string) => scanCta(t).best?.keyword ?? null;

// Phrasings that ask for a comment keyword.
const POSITIVE: Array<[string, string]> = [
  ["Comment the word GUIDE and I will send it to you.", "GUIDE"],
  ["comment guide below", "GUIDE"],
  ["If you want it, comment GUIDE.", "GUIDE"],
  ['Comment "guide" and it is yours.', "GUIDE"],
  ["Comment \u201Cplaybook\u201D for the template.", "PLAYBOOK"],
  ["comment 'system' down below", "SYSTEM"],
  ["Drop SYSTEM in the comments and I'll DM you.", "SYSTEM"],
  ["drop the word system in the comments", "SYSTEM"],
  ["Type GUIDE below.", "GUIDE"],
  ["type guide in the comments", "GUIDE"],
  ["Reply with SCRIPT in the comments.", "SCRIPT"],
  ["Write AI in the comments below.", "AI"],
  ["write playbook below!", "PLAYBOOK"],
  ["Comment, AUTOMATE, below", "AUTOMATE"],
  ["leave the word FREE in the comment section", "FREE"],
  ["put 50-VIDEO in the comments", "50-VIDEO"],
  ['comment "AI SYSTEM" below', "AI SYSTEM"],
  ["COMMENT THE KEYWORD Scale BELOW", "SCALE"],
];
for (const [t, want] of POSITIVE) assert.equal(kw(t), want, `should find ${want} in: ${t}`);

// Not keyword CTAs: none of these may yield a keyword (and so may not enable a landing page).
const NEGATIVE = [
  "Comment below.",
  "comment below what you think",
  "Comment your thoughts.",
  "Leave a comment.",
  "Comment if you agree.",
  "comment down below",
  "Follow for more.",
  "follow for more tips like this",
  "DM me.",
  "DM me GUIDE and I'll send it.",
  "dm me the word guide",
  "Send me a DM.",
  "Message me for the link.",
  "Link in bio.",
  "Check the link in my bio.",
  "Subscribe for more.",
  "Like and share.",
  "Like, comment and subscribe.",
  "drop a comment below",
  "drop a like if this helped",
  "type your answer below",
  "write your email in the comments",
  "Let me know in the comments.",
  "I read every comment.",
  "This comment section is wild.",
  "",
];
for (const t of NEGATIVE) assert.equal(kw(t), null, `no CTA expected in: ${t || "(empty)"}`);

// Mixed transcripts: only the comment CTA counts.
assert.equal(kw("Follow for more. And if you want the guide, DM me GUIDE, or just comment SYSTEM below. Link in bio too."), "SYSTEM");
assert.equal(kw("Send me a DM or comment the word PLAYBOOK. Don't forget to subscribe."), "PLAYBOOK");
assert.equal(kw("Check the link in my bio, then type AUTOMATE in the comments."), "AUTOMATE");

// Several CTAs: the strongest wins, the others are listed; on a tie the last one.
{
  const s = scanCta("Comment GUIDE for part one. At the end: comment the word SYSTEM below and I will send everything.");
  assert.equal(s.best?.keyword, "SYSTEM");
  assert.deepEqual(s.alternatives.map((a) => a.keyword), ["GUIDE"]);
}
{
  const s = scanCta("comment alpha. later, comment beta.");
  assert.equal(s.best?.keyword, "BETA", "tie goes to the later CTA");
  assert.deepEqual(s.alternatives.map((a) => a.keyword), ["ALPHA"]);
}
{
  const s = scanCta("Comment GUIDE below. Again, comment GUIDE below!");
  assert.equal(s.best?.keyword, "GUIDE");
  assert.equal(s.alternatives.length, 0, "the same keyword twice is one CTA");
}

// Offsets, snippet, original casing and confidence.
{
  const t = "Okay so here is the deal. If you want my exact template, comment the word guide below and I'll send it.";
  const b = scanCta(t).best!;
  assert.equal(b.keyword, "GUIDE");
  assert.equal(b.original, "guide");
  assert.equal(t.slice(b.keywordStart, b.keywordEnd), "guide");
  assert.equal(t.slice(b.start, b.end).toLowerCase().startsWith("comment the word guide below"), true);
  assert.ok(b.snippet.includes("comment the word guide below"));
  assert.ok(b.confidence >= 0.9, `the word + below is strong: ${b.confidence}`);
  const bare = scanCta("comment guide").best!;
  assert.ok(bare.confidence < b.confidence, "a bare 'comment X' is weaker");
  const quoted = scanCta('Comment "GUIDE" now').best!;
  assert.equal(quoted.keyword, "GUIDE");
  assert.equal('Comment "GUIDE" now'.slice(quoted.keywordStart, quoted.keywordEnd), "GUIDE");
}

// Keyword normalization and validation.
assert.equal(normalizeKeyword(' "guide!" '), "GUIDE");
assert.equal(normalizeKeyword("ai   system"), "AI SYSTEM");
assert.equal(normalizeKeyword("!!!"), "");
assert.equal(normalizeKeyword("one two three four"), "", "at most three words");
assert.equal(isValidKeyword("Playbook"), true);
assert.equal(isValidKeyword(""), false);
assert.equal(isValidKeyword(null), false);

// Transcript files and stored segments.
const SRT = "1\n00:00:00,000 --> 00:00:02,000\nIf you want it\n\n2\n00:00:02,000 --> 00:00:04,500\n<i>comment GUIDE below</i>\n";
assert.equal(transcriptFromFile("talk.srt", SRT), "If you want it comment GUIDE below");
assert.equal(kw(transcriptFromFile("talk.srt", SRT)), "GUIDE");
const VTT = "WEBVTT\n\nNOTE made by hand\n\n00:00.000 --> 00:02.000\nDrop SYSTEM\n\n00:02.000 --> 00:03.000\nin the comments\n";
assert.equal(kw(transcriptFromFile("talk.vtt", VTT)), "SYSTEM");
assert.equal(transcriptFromFile("talk.txt", "line one\r\nline two\r\n"), "line one\nline two");
assert.equal(transcriptFromSegments([{ start: 0, end: 1, text: " comment" }, { start: 1, end: 2, text: "PLAYBOOK below " }]), "comment PLAYBOOK below");
assert.equal(transcriptFromSegments(null), "");
assert.ok(NO_CTA_MESSAGE.startsWith("No comment keyword found"));

console.log("ctaScan.check: ok");
