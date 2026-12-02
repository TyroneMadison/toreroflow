import { stat } from "node:fs/promises";
import { linkedinPreflight } from "@toreroflow/core";
import { probe } from "./ffmpeg";

/**
 * The LinkedIn preflight on a file on disk (L3, item 26): ffprobe plus the
 * size, through the rules in core. Used when a video is scheduled to LinkedIn
 * and again right before the upload, so a file LinkedIn would refuse never
 * reaches Zernio. An unreadable file is a problem too, not a pass.
 */
export async function linkedinFileProblems(filePath: string): Promise<string[]> {
  try {
    const [meta, bytes] = await Promise.all([probe(filePath), stat(filePath).then((s) => s.size)]);
    return linkedinPreflight({ ...meta, bytes });
  } catch {
    return ["Could not read this video file, so it cannot be checked for LinkedIn. Upload it again."];
  }
}
