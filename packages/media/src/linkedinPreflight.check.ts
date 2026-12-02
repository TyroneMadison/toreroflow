// L3 item 26, real ffmpeg: the LinkedIn preflight on files ffprobe reads.
// A 4 s H.264/AAC MP4 passes; too short, the wrong codec, the wrong container
// and an unreadable file each fail with their own plain message.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { linkedinFileProblems } from "./linkedinPreflight";
import { probe } from "./ffmpeg";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lipre-"));
const make = (name: string, seconds: number, video: string[]) => {
  const out = path.join(dir, name);
  const r = spawnSync(process.env.FFMPEG_PATH ?? "ffmpeg", [
    "-y", "-f", "lavfi", "-i", `testsrc2=size=640x360:rate=30:duration=${seconds}`,
    "-f", "lavfi", "-i", `sine=duration=${seconds}`, "-shortest", ...video, "-b:v", "800k", "-c:a", "aac", out,
  ]);
  assert.equal(r.status, 0, String(r.stderr).slice(-400));
  return out;
};

const good = make("good.mp4", 4, ["-c:v", "libx264", "-preset", "ultrafast"]);
const meta = await probe(good);
assert.match(meta.formatName, /mp4/, "ffprobe names the container");
assert.ok(meta.fps && Math.abs(meta.fps - 30) < 0.5, `frame rate read: ${meta.fps}`);
assert.deepEqual(await linkedinFileProblems(good), [], "a 4 s 640x360 H.264/AAC MP4 passes");

const short = await linkedinFileProblems(make("short.mp4", 2, ["-c:v", "libx264", "-preset", "ultrafast"]));
assert.equal(short.length, 1, JSON.stringify(short));
assert.match(short[0]!, /at least 3 seconds/);

const mpeg4 = await linkedinFileProblems(make("mpeg4.mp4", 4, ["-c:v", "mpeg4"]));
assert.equal(mpeg4.length, 1, JSON.stringify(mpeg4));
assert.match(mpeg4[0]!, /H\.264.*MPEG4/);

const mkv = await linkedinFileProblems(make("good.mkv", 4, ["-c:v", "libx264", "-preset", "ultrafast"]));
assert.equal(mkv.length, 1, JSON.stringify(mkv));
assert.match(mkv[0]!, /MP4, MOV or AVI.*matroska/);

const junk = path.join(dir, "junk.mp4");
await fs.writeFile(junk, "not a video");
assert.deepEqual(await linkedinFileProblems(junk), ["Could not read this video file, so it cannot be checked for LinkedIn. Upload it again."]);
assert.equal((await linkedinFileProblems(path.join(dir, "missing.mp4"))).length, 1, "a missing file is a problem, not a pass");

await fs.rm(dir, { recursive: true, force: true });
console.log("linkedinPreflight.check passed");
