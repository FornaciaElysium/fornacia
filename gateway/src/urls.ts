import { BlockList, isIP } from "node:net";

/**
 * Checks on URLs that users hand to GPU workers (imageUrl, voiceUrl). The workers check again when
 * they download (with the resolved address pinned), so this is a first, cheap filter: it refuses
 * URLs that can only point inside a network before any credit is charged or GPU time is used.
 */

export const MAX_URL_LENGTH = 2048;

const privateV4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 3], // multicast and reserved, up to 255.255.255.255
] as const) {
  privateV4.addSubnet(net, bits, "ipv4");
}

/** Host names that never resolve to a public address. */
const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

/**
 * True for an https URL whose host may be public: not an IP literal in a private, loopback,
 * link-local or reserved range, not an IPv6 literal, not localhost or a single-label name, and no
 * user:password part. (WHATWG URL parsing already turns 0x7f.1 or 2130706433 into 127.0.0.1.)
 */
export function isPublicHttpsUrl(raw: string): boolean {
  if (raw.length > MAX_URL_LENGTH) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  if (host.startsWith("[")) return false; // IPv6 literal: too many ways to reach a private address
  const v = isIP(host);
  if (v === 4) return !privateV4.check(host, "ipv4");
  if (v === 6) return false;
  if (host === "localhost" || !host.includes(".")) return false;
  return !INTERNAL_SUFFIXES.some((s) => host.endsWith(s));
}
