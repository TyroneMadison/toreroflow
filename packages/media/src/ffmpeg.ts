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
 * One frame, 640 wide unless scale says otherwise. inputArgs go before -i: a
 * URL input takes its headers and read timeout there.
 */
export async function extractThumbnail(
  input: string,
  output: string,
  atSec: number,
  inputArgs: string[] = [],
  scale = "640:-2",
): Promise<void> {
  await run(ffmpegBin(), [
    "-y",
    "-ss", atSec.toFixed(2),
    ...inputArgs,
    "-i", input,
    "-frames:v", "1",
    "-vf", `scale=${scale}`,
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
