import assert from "node:assert/strict";
import { pickLanguage, transcribeWindows } from "./transcribe";

// language
assert.deepEqual(pickLanguage({ forced: "es", detected: "en", prob: 0.99 }), { language: "es", source: "set" });
assert.deepEqual(pickLanguage({ detected: "fr", prob: 0.9 }), { language: "fr", source: "detected" });
assert.deepEqual(pickLanguage({ detected: "ar", prob: 0.31 }), { language: "en", source: "fallback" });
assert.deepEqual(pickLanguage({ detected: "ar", prob: 0.31, hint: "es" }), { language: "es", source: "fallback" });
assert.deepEqual(pickLanguage({ detected: "ar", prob: null }), { language: "en", source: "fallback" });
assert.deepEqual(pickLanguage({ detected: "en", prob: null }), { language: "en", source: "detected" });
assert.deepEqual(pickLanguage({}), { language: "en", source: "fallback" });

// Windows: short sources stay one request, a 60 min talk is 7 windows.
assert.deepEqual(transcribeWindows(300), [{ start: 0, dur: 300 }], "short source is one window");
const win = transcribeWindows(3600);
assert.equal(win.length, 7, "60 min splits into 7 overlapping windows");
assert.equal(win[1]!.start, 598, "second window starts 2 s before the first ends");
assert.equal(win[win.length - 1]!.start + win[win.length - 1]!.dur, 3600, "last window reaches the end");

console.log("transcribe.check: all checks passed");
