import dns from "node:dns/promises";
import { isIP } from "node:net";
import { isPublicIp } from "@toreroflow/core";

/**
 * A link a person typed into the knowledge base (AI Responder). It is
 * untrusted: https only, a real site name on the default port, never a host
 * of KB_NEVER_HOSTS, and every address the name resolves to must be public.
 * The API only checks and stores the link. The worker reads it, and checks
 * again after DNS and on every redirect, because a name can move.
 */

/** Sites the knowledge base never reads: the brand's private site (rates and ledgers live there). */
export const KB_NEVER_HOSTS: readonly string[] = ["dudrents.biz"];

type Lookup = (host: string) => Promise<Array<{ address: string }>>;
let lookup: Lookup = (host) => dns.lookup(host, { all: true });
/** The check swaps DNS. */
export const setLinkLookup = (l: Lookup): void => {
  lookup = l;
};

/** Every address the name resolves to is on the public internet (core's isPublicIp, the one list the worker asks too). */
export async function publicHost(host: string): Promise<boolean> {
  const found = await lookup(host).catch(() => []);
  return found.length > 0 && found.every((a) => isPublicIp(a.address));
}

/** The link as it is stored, or why it may not be read, in plain words. */
export async function readableLink(raw: string): Promise<{ url: URL } | { problem: string }> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { problem: "That is not a link. Paste one like https://example.com" };
  }
  if (url.protocol !== "https:") return { problem: "The link must start with https://" };
  if (url.username || url.password) return { problem: "The link cannot hold a login." };
  if (url.port && url.port !== "443") return { problem: "The link cannot name a port." };
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(host.replace(/^\[|\]$/g, "")) || !host.includes(".")) return { problem: "The link needs a site name, like example.com" };
  if (KB_NEVER_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return { problem: "That site is private, so the AI never reads it." };
  let found: Array<{ address: string }>;
  try {
    found = await lookup(host);
  } catch {
    return { problem: "That site could not be found." };
  }
  if (!found.length || !found.every((a) => isPublicIp(a.address))) return { problem: "That site is not on the public internet, so it cannot be read." };
  url.hash = "";
  return { url };
}
