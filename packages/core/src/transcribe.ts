/**
 * Transcription plumbing the worker's transcribe step shares with the checks:
 * which language to keep from whisper's guess, and how a long source is cut
 * into windows for the captions service. Pure.
 */

/** Below this whisper's own detection probability, the guess is not trusted. */
export const LANG_MIN_PROB = 0.6;

export type LanguageSource = "set" | "detected" | "fallback";

/**
 * The language to keep. A language set up front always wins; a confident
 * detection is kept; a weak one falls back to the hint (the client's usual
 * language), else English.
 */
export function pickLanguage(o: { forced?: string | null; detected?: string | null; prob?: number | null; hint?: string | null }): {
  language: string;
  source: LanguageSource;
} {
  if (o.forced) return { language: o.forced, source: "set" };
  const fallback = o.hint || "en";
  if (!o.detected) return { language: fallback, source: "fallback" };
  // ponytail: no probability (an older captions service) means trust it only
  // when it agrees with the hint.
  if (o.prob == null) return o.detected === fallback ? { language: o.detected, source: "detected" } : { language: fallback, source: "fallback" };
  return o.prob >= LANG_MIN_PROB ? { language: o.detected, source: "detected" } : { language: fallback, source: "fallback" };
}

export interface TranscribeWindow {
  start: number;
  dur: number;
}

/** Sources at or under this length go to the captions service in one request. */
export const WINDOW_THRESHOLD_SEC = 20 * 60;

/**
 * Window plan for a long source: 10 min windows overlapping by 2 s. Under the
 * threshold the whole file is one window, so short clips behave as before.
 */
export function transcribeWindows(durationSec: number, windowSec = 600, overlapSec = 2): TranscribeWindow[] {
  if (!(durationSec > WINDOW_THRESHOLD_SEC)) return [{ start: 0, dur: Math.max(0, durationSec) }];
  const out: TranscribeWindow[] = [];
  for (let s = 0; s < durationSec; s += windowSec - overlapSec) {
    out.push({ start: s, dur: Math.min(windowSec, durationSec - s) });
    if (s + windowSec >= durationSec) break;
  }
  return out;
}
