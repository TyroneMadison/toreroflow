// "Is this address public": the one function the API and the worker ask
// before a typed link is stored or called. Measured against node's own
// BlockList holding the list the worker (publicHost.ts) and the API
// (knowledgeLink.ts) each kept: the two were the same 21 ranges, so this is
// their union. Named cases first, then both edges of every range, then
// random addresses.
import assert from "node:assert/strict";
import { BlockList, isIP } from "node:net";
import { isPublicIp } from "./publicIp";

const V4: [string, number][] = [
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
const V6: [string, number][] = [
  ["::", 127],
  ["64:ff9b::", 96],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
];
const oracle = new BlockList();
for (const [net, bits] of V4) oracle.addSubnet(net, bits, "ipv4");
for (const [net, bits] of V6) oracle.addSubnet(net, bits, "ipv6");
/** What both callers answered before: an address, and in none of the ranges. */
const was = (ip: string): boolean => isIP(ip) !== 0 && !oracle.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");

// Never public: this machine, a private network, the cloud metadata address, carrier NAT, test ranges, multicast.
for (const ip of [
  "0.0.0.0",
  "10.0.0.7",
  "100.64.0.1",
  "127.0.0.1",
  "169.254.169.254",
  "172.16.0.1",
  "172.31.255.255",
  "192.0.0.8",
  "192.0.2.1",
  "192.168.1.1",
  "198.18.0.1",
  "198.19.255.255",
  "198.51.100.7",
  "203.0.113.9",
  "224.0.0.1",
  "255.255.255.255",
  "::",
  "::1",
  "0:0:0:0:0:0:0:1",
  "::ffff:10.0.0.1",
  "::ffff:7f00:1",
  "::FFFF:169.254.169.254",
  "64:ff9b::10.0.0.1",
  "64:ff9b::a00:1",
  "2001::1",
  "2001:db8::1",
  "2002:a00:1::1",
  "fc00::1",
  "fd12:3456:789a::1",
  "fe80::1",
  "fe80::1%eth0",
  "febf::1",
  "ff02::1",
  "[::1]",
  "[fd00::1]",
]) {
  assert.equal(isPublicIp(ip), false, `${ip} is not a public address`);
}

// Public, the nearest neighbours of the ranges included.
for (const ip of [
  "1.1.1.1",
  "8.8.8.8",
  "9.255.255.255",
  "11.0.0.0",
  "93.184.216.34",
  "100.63.255.255",
  "100.128.0.0",
  "126.255.255.255",
  "128.0.0.0",
  "169.253.255.255",
  "169.255.0.0",
  "172.15.255.255",
  "172.32.0.0",
  "192.0.1.1",
  "192.0.3.0",
  "192.167.255.255",
  "192.169.0.0",
  "198.17.255.255",
  "198.20.0.0",
  "203.0.114.10",
  "223.255.255.255",
  "::ffff:8.8.8.8",
  "2606:4700::1111",
  "2606:4700:0:0:0:0:0:1111",
  "2003::1",
  "2A00:1450:4001::1",
  "[2606:4700::1111]",
]) {
  assert.equal(isPublicIp(ip), true, `${ip} is a public address`);
}

// Not an address at all: never public. A name is looked up first, and the short, octal and hex spellings of
// 127.0.0.1 are not read as an address here (URL.hostname already turns them into the dotted form).
for (const text of ["", " ", "localhost", "example.com", "127.1", "0x7f.0.0.1", "010.0.0.1", "2130706433", "1.2.3", "1.2.3.4.5", "256.1.1.1", "1.2.3.4%eth0", ":::", "1::2::3", "gggg::1", "12345::1", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7:8::", "::1.2.3", "1.2.3.4::1", "::ffff:1.2.3.4:1"]) {
  assert.equal(isPublicIp(text), false, `"${text}" is not an address`);
}

// Both edges of every range, and the address on each side of it.
const hex = (n: bigint): string => Array.from({ length: 8 }, (_, i) => ((n >> BigInt(112 - 16 * i)) & 0xffffn).toString(16)).join(":");
const dotted = (n: bigint): string => [24n, 16n, 8n, 0n].map((s) => String((n >> s) & 255n)).join(".");
const numberOf = (ip: string, size: bigint): bigint =>
  size === 32n
    ? ip.split(".").reduce((n, p) => (n << 8n) | BigInt(p), 0n)
    : (() => {
        const [head, tail = ""] = ip.split("::");
        const h = head ? head.split(":") : [];
        const t = tail ? tail.split(":") : [];
        return [...h, ...Array<string>(8 - h.length - t.length).fill("0"), ...t].reduce((n, g) => (n << 16n) | BigInt(`0x${g}`), 0n);
      })();
let edges = 0;
for (const [list, size, show] of [[V4, 32n, dotted], [V6, 128n, hex]] as const) {
  for (const [net, bits] of list) {
    const first = numberOf(net, size);
    const last = first + (1n << (size - BigInt(bits))) - 1n;
    for (const n of [first - 1n, first, last, last + 1n]) {
      if (n < 0n || n >= 1n << size) continue;
      const ip = show(n);
      assert.equal(isPublicIp(ip), was(ip), `${ip}, an edge of ${net}/${bits}`);
      edges++;
    }
  }
}

// Random addresses, the same every run, written the ways an address can be written.
let seed = 20261220;
const rnd = (n: number): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0), Math.floor((seed / 2 ** 32) * n));
// Half of each part comes from the numbers the ranges turn on, so the rules are hit and not only the open internet.
const part = (near: number[]): number => (rnd(2) ? near[rnd(near.length)]! : rnd(256));
const HEADS = ["0", "64", "64:ff9b", "2001", "2001:0", "2001:db8", "2002", "fc00", "fd00", "fe80", "febf", "fec0", "ff00", "2606:4700"];
for (let i = 0; i < 20000; i++) {
  const four = [part([0, 10, 100, 127, 169, 172, 192, 198, 203, 224, 240, 255]), part([0, 15, 16, 18, 19, 31, 32, 51, 63, 64, 127, 128, 168, 254]), part([0, 2, 100, 113]), rnd(256)].join(".");
  for (const ip of [four, `::ffff:${four}`, `64:ff9b::${four}`]) assert.equal(isPublicIp(ip), was(ip), ip);
  const groups = Array.from({ length: 8 }, () => (rnd(3) ? rnd(65536) : 0).toString(16));
  const six = rnd(2) ? groups.join(":") : `${HEADS[rnd(HEADS.length)]}:${groups.slice(0, 4).join(":")}::${groups[7]}`;
  assert.equal(isIP(six), 6, six);
  assert.equal(isPublicIp(six), was(six), six);
  assert.equal(isPublicIp(six.toUpperCase()), was(six), six.toUpperCase());
}

console.log(`publicIp.check: ok (${V4.length + V6.length} ranges, ${edges} edges, 20000 random rounds)`);
