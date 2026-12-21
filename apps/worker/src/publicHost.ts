import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPublicIp } from "@toreroflow/core";

/**
 * A URL a person typed is untrusted: before the worker calls one, its host
 * must be a public address. Loopback, private, carrier, link-local (the cloud
 * metadata address is one) and multicast ranges are refused, for a name after
 * DNS and for an address typed as numbers. Call it again for every redirect
 * that is followed. The ranges are core's isPublicIp, the one list the API
 * asks too.
 *
 * ponytail: checks the addresses DNS gives now, and the fetch that follows
 * looks the name up again, so a host that changes its answer between the two
 * (DNS rebinding) gets through. Pin the address with a custom dispatcher if a
 * call here ever goes to a host that is not the brand's own site.
 */
export type HostLookup = (host: string) => Promise<Array<{ address: string; family: number }>>;
let resolve: HostLookup = (host) => lookup(host, { all: true });
/** The check swaps DNS for a table. */
export const setHostLookup = (l: HostLookup): void => {
  resolve = l;
};

/** Throws unless the URL is http or https and every address of its host is public. Never the URL in the message. */
export async function assertPublicUrl(url: string): Promise<void> {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http and https links are called");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host);
  if (!found.length || found.some((a) => !isPublicIp(a.address))) {
    throw new Error("The link points to a private address");
  }
}
