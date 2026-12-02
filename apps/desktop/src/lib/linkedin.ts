import { isOwnBrand, linkedinVideoBlock, type LinkedInStatus } from "@toreroflow/core";

/**
 * LinkedIn on the desktop (J2, Torerone only): which accounts the schedule
 * picker offers, and the words on the read-only Connected Accounts row.
 */

/**
 * The accounts the upload and schedule picker offers. Never X: nothing posts
 * there from the calendar (J1). LinkedIn only on Torerone, the one brand whose
 * LinkedIn is imported; any other brand's picker reads exactly as before.
 */
export function uploadAccounts<A extends { platform: string; status: string }>(client: { name: string; accounts: A[] } | null | undefined): A[] {
  if (!client) return [];
  const own = isOwnBrand(client.name);
  return client.accounts.filter((a) => a.status === "connected" && a.platform !== "x" && (own || a.platform !== "linkedin"));
}

/**
 * Ticked when the picker opens: every account but LinkedIn. Tyrone also posts
 * to his LinkedIn by hand, so a video goes there only when he ticks it.
 */
export const tickedByDefault = (a: { platform: string }): boolean => a.platform !== "linkedin";

/** Why a video cannot go to LinkedIn here (one video, 3 seconds to 10 minutes), or null. */
export const linkedinBlock = (asset: { kind: string; durationSec: number | null }): string | null => linkedinVideoBlock(asset);

/** The second line of the LinkedIn row: account type and the Zernio profile it is under. */
export function linkedinWhere(s: LinkedInStatus): string {
  const type = s.accountType === "personal" ? "Personal profile" : s.accountType === "organization" ? "Company page" : "LinkedIn account";
  if (!s.zernioProfile) return type;
  const name = s.zernioProfile.name ?? "unnamed";
  return `${type}, Zernio profile "${name}"${s.zernioProfile.isBrandProfile ? "" : " (not this brand's own, works as is)"}`;
}

/** The grants line: uploads and analytics only. */
export function linkedinGrants(s: LinkedInStatus): Array<{ label: string; ok: boolean; scope: string }> {
  return [
    { label: "Uploads", ok: s.uploads.granted, scope: s.uploads.scope },
    { label: "Analytics", ok: s.analytics.granted, scope: s.analytics.scope },
  ];
}

/** Manual uploads, in words, or null when there are none. */
export function linkedinManualLine(s: LinkedInStatus): string | null {
  const { tagged, waiting } = s.manual;
  if (!tagged && !waiting) return null;
  const parts = [];
  if (tagged) parts.push(`${tagged} posted by hand ${tagged === 1 ? "is" : "are"} tied to calendar videos`);
  if (waiting) parts.push(`${waiting} ${waiting === 1 ? "waits" : "wait"} for you to confirm in the calendar`);
  return parts.join(", ") + ".";
}
