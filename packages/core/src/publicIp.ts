/**
 * Is this address on the public internet?
 *
 * A link a person typed is untrusted. Before the server stores it or calls
 * it, every address of its host must be public, or a link could point the
 * server at its own network (the cloud metadata address is link-local). The
 * API and the worker both ask this one function, so their lists cannot drift.
 *
 * Takes an address as text, IPv4 or IPv6, the way DNS or URL.hostname gives
 * it. Anything that is not an address is not public: a host name is looked
 * up first, by the caller. Pure, no node module: this package also runs in
 * the desktop bundle.
 */

// Private, loopback, link-local, carrier NAT, protocol, documentation, benchmark, multicast and reserved ranges.
const NOT_PUBLIC_V4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
];
const NOT_PUBLIC_V6: ReadonlyArray<readonly [string, number]> = [
  ["::", 127],
  // The IPv6 ranges that carry an IPv4 address inside (NAT64, Teredo, 6to4): a private one could hide there.
  ["64:ff9b::", 96],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
];

/** IPv4 text as two 16 bit groups, or null. Dotted decimal only: no leading zero, no short, octal or hex form. */
function v4(text: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  return m.slice(1).every((part, i) => b[i]! <= 255 && String(b[i]) === part) ? [(b[0]! << 8) | b[1]!, (b[2]! << 8) | b[3]!] : null;
}

/** IPv6 text as eight 16 bit groups, or null. Reads "::" and an IPv4 tail (::ffff:10.0.0.1). */
function v6(text: string): number[] | null {
  let s = text;
  if (s.includes(".")) {
    const cut = s.lastIndexOf(":") + 1;
    const tail = v4(s.slice(cut));
    if (!tail) return null;
    s = `${s.slice(0, cut)}${tail[0]!.toString(16)}:${tail[1]!.toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (h: string) => (h ? h.split(":") : []);
  const head = groupsOf(halves[0]!);
  const tail = groupsOf(halves[1] ?? "");
  const gap = 8 - head.length - tail.length;
  if (halves.length === 2 ? gap < 1 : gap !== 0) return null;
  const groups = [...head, ...Array<string>(gap).fill("0"), ...tail];
  return groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) ? groups.map((g) => parseInt(g, 16)) : null;
}

/** The first `bits` bits of the address are the network's. */
const within = (address: number[], net: number[], bits: number): boolean =>
  net.every((g, i) => {
    const counted = Math.min(16, Math.max(0, bits - i * 16));
    return address[i]! >>> (16 - counted) === g >>> (16 - counted);
  });
const listed = (address: number[], list: typeof NOT_PUBLIC_V4, read: (text: string) => number[] | null): boolean =>
  list.some(([net, bits]) => within(address, read(net)!, bits));

export function isPublicIp(address: string): boolean {
  const text = address.trim().replace(/^\[|\]$/g, "");
  const four = v4(text);
  if (four) return !listed(four, NOT_PUBLIC_V4, v4);
  // A zone (fe80::1%eth0) names the network card, not the address.
  const six = v6(text.replace(/%.*$/, ""));
  if (!six) return false;
  // ::ffff:10.0.0.1 is the IPv4 address 10.0.0.1 written as IPv6.
  if (six[5] === 0xffff && six.slice(0, 5).every((g) => g === 0)) return !listed(six.slice(6), NOT_PUBLIC_V4, v4);
  return !listed(six, NOT_PUBLIC_V6, v6);
}
