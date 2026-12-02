import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { join } from "node:path";

// Resolved lazily so dotenv (loaded by the host app) runs first.
const ffmpegBin = (): string => process.env.FFMPEG_PATH ?? "ffmpeg";
const ffprobeBin = (): string => process.env.FFPROBE_PATH ?? "ffprobe";

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(-800)}`));
    });
  });
}

export interface ProbeResult {
  durationSec: number;
  width: number;
  height: number;
  /** Codec names as ffprobe reports them, empty when the stream is absent. */
  videoCodec: string;
  audioCodec: string;
  /** Video pixel format, e.g. "yuv420p". Browsers decode little else. */
  pixFmt: string;
  /** ffprobe's container names, e.g. "mov,mp4,m4a,3gp,3g2,mj2" (LinkedIn preflight, L3). */
  formatName: string;
  /** Average frames per second of the video stream, or null when unknown. */
  fps: number | null;
}

/** "30000/1001" to 29.97; null for "0/0" or anything unreadable. */
export function parseRate(r: string | undefined): number | null {
  const [a, b] = (r ?? "").split("/").map(Number);
  if (!a || !Number.isFinite(a)) return null;
  const v = b ? a / b : a;
  return Number.isFinite(v) && v > 0 ? v : null;
}

export async function probe(path: string): Promise<ProbeResult> {
  const out = await run(ffprobeBin(), [
    "-v", "error",
    "-print_format", "json",
    "-show_format", "-show_streams",
    path,
  ]);
  const data = JSON.parse(out) as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      pix_fmt?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
    }>;
  };
  const video = data.streams?.find((s) => s.codec_type === "video");
  const audio = data.streams?.find((s) => s.codec_type === "audio");
  return {
    durationSec: Number.parseFloat(data.format?.duration ?? "0") || 0,
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    videoCodec: video?.codec_name ?? "",
    audioCodec: audio?.codec_name ?? "",
    pixFmt: video?.pix_fmt ?? "",
    formatName: data.format?.format_name ?? "",
    fps: parseRate(video?.avg_frame_rate) ?? parseRate(video?.r_frame_rate),
  };
}

/**
 * Duration in seconds from ffprobe, or null when the file cannot be read.
 *
 * A missing or unreadable file is not a duration of zero. Callers that also
 * have a stored measurement can fall back to it; inventing 0 would look like
 * a clip that is allowed everywhere.
 */
export async function probeDuration(filePath: string): Promise<number | null> {
  try {
    const meta = await probe(filePath);
    return Number.isFinite(meta.durationSec) && meta.durationSec > 0 ? meta.durationSec : null;
  } catch {
    return null;
  }
}

/**
 * Whether a file can go straight into a `<video>` element as it is.
 *
 * The editor's preview needs something the webview can decode. Making that
 * copy costs about as long as the transcription does, and for footage exported
 * by a phone or by CapCut it is spent turning an H.264 MP4 into a slightly
 * larger H.264 MP4. Sources that genuinely need it are ProRes, HEVC, 10-bit,
 * anything above 1080 wide (where the point is smooth scrubbing rather than
 * decodability), and audio the webview will not take.
 *
 * Deliberately conservative: a false negative costs the encode that used to
 * happen every time anyway, while a false positive is a preview that will not
 * play at all.
 */
export function isBrowserReady(meta: ProbeResult): boolean {
  return (
    meta.videoCodec === "h264" &&
    meta.pixFmt === "yuv420p" &&
    meta.width > 0 &&
    meta.width <= 1080 &&
    (meta.audioCodec === "aac" || meta.audioCodec === "")
  );
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  words?: { start: number; end: number; word: string }[];
}

// Uploaded VIDEOS are published exactly as exported: no reframe, no caption
// burn-in. Carousel slides are the exception, conformed below, because both
// platforms force every item in a set to one aspect ratio and "the operator
// crops each slide deliberately" is the entire feature.

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Conform one carousel slide to the set's geometry.
 *
 * With a crop rect (from the builder's pan/zoom), that exact region is cut
 * and scaled. Without one, the slide is center-cropped to fill: scale up to
 * cover the target, then cut the middle, which needs no knowledge of the
 * source dimensions.
 *
 * The output extension picks the path: .jpg writes one frame (this is also
 * what turns a WebP into something Instagram accepts), .mp4 re-encodes to
 * H.264 with its audio kept. Videos in a carousel are short by nature, so a
 * re-encode is seconds, not minutes.
 */
export async function conformSlide(
  input: string,
  output: string,
  target: { width: number; height: number },
  crop: CropRect | null,
): Promise<void> {
  const vf = crop
    ? `crop=${Math.round(crop.width)}:${Math.round(crop.height)}:${Math.round(crop.x)}:${Math.round(crop.y)},scale=${target.width}:${target.height}`
    : `scale=${target.width}:${target.height}:force_original_aspect_ratio=increase,crop=${target.width}:${target.height}`;
  const args = ["-y", "-i", input];
  if (output.endsWith(".jpg")) {
    args.push("-vf", vf, "-frames:v", "1", "-q:v", "2", output);
  } else {
    args.push(
      "-vf", vf,
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "20",
      "-c:a", "aac",
      "-b:a", "128k",
      "-movflags", "+faststart",
      output,
    );
  }
  await run(ffmpegBin(), args);
}

/**
 * Browser-safe editor proxy: H.264 at most 1080 wide, aspect preserved.
 * The preview plays this; the render always uses the original. Same encode
 * recipe as conformSlide's video branch, one notch lighter on quality
 * because a proxy is scrubbed, not published.
 */
export async function conformProxy(input: string, output: string): Promise<void> {
  await run(ffmpegBin(), [
    "-y", "-i", input,
    // Never upscale; trunc keeps both dimensions even for libx264.
    "-vf", "scale=trunc(min(1080\\,iw)/2)*2:-2",
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "22",
    "-c:a", "aac",
    "-b:a", "128k",
    "-movflags", "+faststart",
    output,
  ]);
}

/** One image strip of `frames` tiles, 160px wide each, for the timeline lane. */
export async function filmstrip(input: string, output: string, frames = 10): Promise<void> {
  const { durationSec } = await probe(input);
  const fps = frames / Math.max(durationSec, 0.1);
  await run(ffmpegBin(), [
    "-y", "-i", input,
    "-vf", `fps=${fps},scale=160:-2,tile=${frames}x1`,
    "-frames:v", "1",
    "-q:v", "4",
    output,
  ]);
}

/**
 * The frames the analyzer looks at: `count` stills spread evenly across the
 * runtime, skipping the first and last 2 percent so a black lead-in or a
 * trailing fade never burns one of twelve chances to see the video.
 *
 * One pass, not `count` seeks: fps = (count - 1) / span puts frame 1 at 2
 * percent and the last frame at 98 percent. ffmpeg can emit an extra frame at
 * the boundary, so the count is enforced on the way out rather than trusted.
 */
export async function sampleFrames(
  input: string,
  outDir: string,
  count: number,
  durationSec: number,
): Promise<string[]> {
  const n = Math.max(1, Math.floor(count));
  const duration = Math.max(durationSec, 0);
  const start = duration * 0.02;
  const span = Math.max(duration * 0.96, 0.1);
  await fs.mkdir(outDir, { recursive: true });
  await run(ffmpegBin(), [
    "-y",
    "-ss", start.toFixed(3),
    "-i", input,
    // A hair past the span so the closing frame lands rather than being cut.
    "-t", (span + 0.05).toFixed(3),
    "-vf", `fps=${n > 1 ? (n - 1) / span : 1 / span},scale=640:-2`,
    "-q:v", "4",
    join(outDir, "frame-%02d.jpg"),
  ]);
  const names = (await fs.readdir(outDir)).filter((f) => /^frame-\d+\.jpg$/.test(f)).sort();
  return names.slice(0, n).map((f) => join(outDir, f));
}

/**
 * One frame, 640 wide. inputArgs go before -i: a URL input takes its
 * headers and read timeout there.
 */
export async function extractThumbnail(
  input: string,
  output: string,
  atSec: number,
  inputArgs: string[] = [],
): Promise<void> {
  await run(ffmpegBin(), [
    "-y",
    "-ss", atSec.toFixed(2),
    ...inputArgs,
    "-i", input,
    "-frames:v", "1",
    "-vf", "scale=640:-2",
    "-q:v", "3",
    output,
  ]);
}

/**
 * The Instagram copy of a long-form video: H.264/AAC, at most 1080 wide (or
 * 1080x1920 when cropped to a centre 9:16), at a bitrate that keeps it under
 * the provider's 300MB. The original is untouched; YouTube gets that.
 *
 * Written to a temp name and renamed, so a half-finished encode is never
 * mistaken for a finished copy.
 */
export async function instagramCopy(
  input: string,
  output: string,
  opts: { crop916: boolean; videoKbps: number },
): Promise<void> {
  const vf = opts.crop916
    ? "crop=trunc(ih*9/16/2)*2:ih,scale=1080:1920"
    : // Fit inside 1920x1920 (Instagram's width cap), never upscale, even sizes.
      "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2";
  // Unique per run: the queued copy and a publish that cannot wait may race.
  const tmp = `${output}.${process.pid}-${Date.now()}.part.mp4`;
  await run(ffmpegBin(), [
    "-y", "-i", input,
    "-vf", vf,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-b:v", `${opts.videoKbps}k`,
    "-maxrate", `${opts.videoKbps}k`,
    "-bufsize", `${opts.videoKbps * 2}k`,
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-b:a", "128k",
    "-movflags", "+faststart",
    tmp,
  ]);
  await fs.rename(tmp, output);
}

/** pts_time values from ffmpeg showinfo lines, rounded to ms, ascending. */
export function parseSceneCuts(stderr: string, minGap = 0.5): number[] {
  const out: number[] = [];
  for (const m of stderr.matchAll(/showinfo[^\n]*\bpts_time:\s*([0-9.]+)/g)) {
    const t = Math.round(Number(m[1]) * 1000) / 1000;
    // A flash or a fast pan scores as several cuts in a row; keep the first.
    if (Number.isFinite(t) && t > 0 && (out.length === 0 || t - out[out.length - 1] >= minGap)) out.push(t);
  }
  return out;
}

/**
 * Camera-cut times in seconds via ffmpeg's scene score, the shot boundaries
 * auto reframe works between. Decoded small: the score barely changes with
 * size and a 4K hour is otherwise minutes of decode.
 */
export function sceneCuts(input: string, threshold = 0.3): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpegBin(),
      ["-nostdin", "-hide_banner", "-i", input, "-an", "-vf", `scale=320:-2,select='gt(scene,${threshold})',showinfo`, "-f", "null", "-"],
      { windowsHide: true },
    );
    let err = "";
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(parseSceneCuts(err));
      else reject(new Error(`ffmpeg scene detection exited ${code}: ${err.slice(-800)}`));
    });
  });
}
