"""Toreroflow captions microservice: local transcription via faster-whisper.

Run: .venv\\Scripts\\python.exe -m uvicorn main:app --port 4710
The model downloads on first use and is cached by HF. WHISPER_MODEL picks it
(default "small", the master prompt's accuracy floor for word-level cuts;
"base" is still available), WHISPER_DEVICE / WHISPER_COMPUTE pick where it
runs (default cpu / int8).
"""

import os

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="toreroflow-captions")
_model = None


def get_model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel

        _model = WhisperModel(
            os.environ.get("WHISPER_MODEL", "small"),
            device=os.environ.get("WHISPER_DEVICE", "cpu"),
            compute_type=os.environ.get("WHISPER_COMPUTE", "int8"),
            cpu_threads=int(os.environ.get("WHISPER_THREADS", "0")),
        )
    return _model


class TranscribeRequest(BaseModel):
    path: str
    # ISO code ("en", "es"); None lets whisper detect it.
    language: str | None = None
    # Optional window, in seconds. The worker windows long sources itself so
    # one request never outlives its timeout; times come back absolute.
    start: float | None = None
    dur: float | None = None
    # Phase 9: used instead of a weak detection (probability under
    # min_language_prob), e.g. the client's usual language or "en".
    fallback_language: str | None = None
    min_language_prob: float = 0.6


def _window_audio(path: str, start: float, dur: float | None):
    """Decode [start, start+dur) (or the whole file) to 16 kHz mono float32 via ffmpeg."""
    import subprocess

    import numpy as np

    raw = subprocess.run(
        [
            "ffmpeg", "-nostdin", "-v", "error",
            "-ss", str(start), *(["-t", str(dur)] if dur is not None else []), "-i", path,
            "-ac", "1", "-ar", "16000", "-f", "f32le", "-",
        ],
        check=True, capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32)


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "service": "toreroflow-captions"}


@app.post("/transcribe")
def transcribe(req: TranscribeRequest) -> dict:
    offset = 0.0
    try:
        # ponytail: whole files go through ffmpeg too. PyAV's decode of a
        # 20 min VP9/Opus webm handed whisper only the last ten minutes (the
        # first 600 s came back empty, language guessed "ur"); the ffmpeg
        # window path transcribed the same audio fine. Under the 20 min
        # window threshold the float32 buffer stays under ~80 MB.
        if req.start is not None and req.dur is not None:
            offset = max(0.0, req.start)
            audio = _window_audio(req.path, offset, req.dur)
        else:
            audio = _window_audio(req.path, 0.0, None)
        def run(language):
            return get_model().transcribe(
                audio, vad_filter=True, word_timestamps=True, language=language,
                # ponytail: on a 20 min talk, conditioning on the previous text let
                # one hallucinated loop ("you know what") swallow the first ten
                # minutes; 0-600 s alone transcribed fine. Off keeps windows honest.
                condition_on_previous_text=False,
                # Language from four 30 s probes, not one: the same talk came back
                # "ur", "nl", "zh" off its opening alone and lost most English words.
                language_detection_segments=4,
            )

        segments, info = run(req.language)
        detected, prob, source = info.language, info.language_probability, "set" if req.language else "detected"
        # Segments are lazy, so a weak guess costs only the detection probes.
        if not req.language and req.fallback_language and prob < req.min_language_prob and detected != req.fallback_language:
            segments, info = run(req.fallback_language)
            source = "fallback"
        out = [
            {
                "start": round(s.start + offset, 3),
                "end": round(s.end + offset, 3),
                "text": s.text.strip(),
                "words": [
                    {
                        "start": round(w.start + offset, 3),
                        "end": round(w.end + offset, 3),
                        "word": w.word.strip(),
                    }
                    for w in (s.words or [])
                ],
            }
            for s in segments
        ]
    except Exception as exc:  # surface as a clean 500 for the worker
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return {
        "language": info.language,
        "languageProbability": None if source == "set" else round(float(prob), 3),
        "languageSource": source,
        "detectedLanguage": detected,
        "durationSec": info.duration,
        "segments": out,
    }
