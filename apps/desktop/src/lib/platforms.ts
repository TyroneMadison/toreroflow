import { PLATFORMS as ALL_PLATFORMS, PLATFORM_LABELS, type Platform } from "@toreroflow/core";

/**
 * The platforms the app connects and posts to. X exists in the data model for
 * Torerone's keyword triggers (J1) and is left out here, so every connect list
 * and picker reads exactly as before for every brand.
 */
export const PLATFORMS: Platform[] = ALL_PLATFORMS.filter((p) => p !== "x");
import type { PlatformId } from "../components/Pf";

/** Platform → prototype tile id (.pf.ig etc.). */
export const PF_ID: Record<Platform, PlatformId> = {
  instagram: "ig",
  tiktok: "tt",
  youtube: "yt",
  snapchat: "sc",
  facebook: "fb",
  x: "x",
};

/** Short-form surface name per platform, matching the prototype copy. */
export const SURFACE_LABEL: Record<Platform, string> = {
  instagram: "Reels",
  tiktok: "TikTok",
  youtube: "Shorts",
  snapchat: "Spotlight",
  facebook: "Facebook",
  x: "X",
};

export { PLATFORM_LABELS };
export type { Platform };
