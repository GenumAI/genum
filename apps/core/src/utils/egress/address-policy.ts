import { isIPv4, isIPv6 } from "node:net";

/**
 * Which IP addresses an outbound request to a user-configured endpoint (a custom
 * OpenAI-compatible provider) may connect to on a cloud instance.
 *
 * Only public unicast addresses are allowed. Everything that reaches the instance itself,
 * its private network or the cloud metadata service is refused: loopback, RFC 1918,
 * link-local (169.254.169.254 lives there), CGNAT, "this network", multicast, reserved and
 * documentation ranges, and the IPv6 equivalents. An IPv6 address that embeds an IPv4 one
 * (mapped, compatible, NAT64, 6to4) is judged by the IPv4 address inside it.
 */

type Cidr = [network: bigint, prefix: number];

const IPV4_DENY: Cidr[] = [
	"0.0.0.0/8", // "this network"
	"10.0.0.0/8", // private
	"100.64.0.0/10", // CGNAT
	"127.0.0.0/8", // loopback
	"169.254.0.0/16", // link-local, cloud metadata
	"172.16.0.0/12", // private
	"192.0.0.0/24", // IETF protocol assignments
	"192.0.2.0/24", // documentation
	"192.88.99.0/24", // 6to4 relay anycast
	"192.168.0.0/16", // private
	"198.18.0.0/15", // benchmarking
	"198.51.100.0/24", // documentation
	"203.0.113.0/24", // documentation
	"224.0.0.0/4", // multicast
	"240.0.0.0/4", // reserved, broadcast
].map((c) => parseCidr(c, 32));

const IPV6_DENY_IN_GLOBAL: Cidr[] = [
	"2001::/32", // Teredo
	"2001:db8::/32", // documentation
	"2001:10::/28", // ORCHID
	"2001:20::/28", // ORCHIDv2
].map((c) => parseCidr(c, 128));

function parseCidr(cidr: string, bits: 32 | 128): Cidr {
	const [addr, prefix] = cidr.split("/");
	const value = bits === 32 ? ipv4ToBigInt(addr) : ipv6ToBigInt(addr);
	if (value === null) throw new Error(`bad CIDR ${cidr}`);
	return [value, Number(prefix)];
}

function inCidr(value: bigint, [network, prefix]: Cidr, bits: number): boolean {
	const shift = BigInt(bits - prefix);
	return value >> shift === network >> shift;
}

function ipv4ToBigInt(addr: string): bigint | null {
	if (!isIPv4(addr)) return null;
	return addr.split(".").reduce((acc, octet) => (acc << 8n) | BigInt(Number(octet)), 0n);
}

function ipv6ToBigInt(input: string): bigint | null {
	let addr = input;
	const zone = addr.indexOf("%");
	if (zone !== -1) addr = addr.slice(0, zone);
	if (!isIPv6(addr)) return null;

	// A trailing dotted quad (::ffff:1.2.3.4) is two 16-bit groups.
	const lastColon = addr.lastIndexOf(":");
	const tail = addr.slice(lastColon + 1);
	if (tail.includes(".")) {
		const v4 = ipv4ToBigInt(tail);
		if (v4 === null) return null;
		addr = `${addr.slice(0, lastColon + 1)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
	}

	const [head, rest] = addr.split("::");
	const headGroups = head ? head.split(":") : [];
	const restGroups = rest === undefined ? [] : rest ? rest.split(":") : [];
	const missing = 8 - headGroups.length - restGroups.length;
	if (rest === undefined && missing !== 0) return null;
	const groups = [
		...headGroups,
		...Array(rest === undefined ? 0 : missing).fill("0"),
		...restGroups,
	];
	if (groups.length !== 8) return null;
	return groups.reduce((acc, g) => (acc << 16n) | BigInt(Number.parseInt(g, 16)), 0n);
}

function isAllowedIPv4Value(value: bigint): boolean {
	return !IPV4_DENY.some((cidr) => inCidr(value, cidr, 32));
}

const V6 = (s: string) => ipv6ToBigInt(s) as bigint;
const MAPPED: Cidr = [V6("::ffff:0:0"), 96];
const COMPAT: Cidr = [V6("::"), 96]; // also covers :: and ::1
const NAT64: Cidr = [V6("64:ff9b::"), 96];
const SIX_TO_FOUR: Cidr = [V6("2002::"), 16];
const GLOBAL_UNICAST: Cidr = [V6("2000::"), 3];

function isAllowedIPv6Value(value: bigint): boolean {
	const low32 = value & 0xffffffffn;
	if (inCidr(value, MAPPED, 128) || inCidr(value, NAT64, 128)) return isAllowedIPv4Value(low32);
	if (inCidr(value, COMPAT, 128)) {
		// ::, ::1 and the deprecated IPv4-compatible form; none of them is a public endpoint
		// unless the embedded IPv4 address is.
		return low32 > 0xffffn && isAllowedIPv4Value(low32);
	}
	if (inCidr(value, SIX_TO_FOUR, 128)) return isAllowedIPv4Value((value >> 80n) & 0xffffffffn);
	// Everything outside 2000::/3 -- unique local fc00::/7, link-local fe80::/10,
	// multicast ff00::/8, discard 100::/64 -- is not public unicast.
	if (!inCidr(value, GLOBAL_UNICAST, 128)) return false;
	return !IPV6_DENY_IN_GLOBAL.some((cidr) => inCidr(value, cidr, 128));
}

/**
 * True when `address` (an IPv4 or IPv6 literal, IPv6 optionally in brackets) is a public
 * unicast address. Anything that does not parse as an IP address is not allowed.
 */
export function isPublicAddress(address: string): boolean {
	const addr = address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
	const v4 = ipv4ToBigInt(addr);
	if (v4 !== null) return isAllowedIPv4Value(v4);
	const v6 = ipv6ToBigInt(addr);
	if (v6 !== null) return isAllowedIPv6Value(v6);
	return false;
}
