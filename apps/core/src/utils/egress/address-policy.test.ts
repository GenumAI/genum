import { describe, it, expect } from "vitest";
import { isPublicAddress } from "./address-policy";

describe("isPublicAddress", () => {
	it.each([
		// public
		["8.8.8.8", true],
		["1.1.1.1", true],
		["104.18.0.1", true],
		["172.32.0.1", true],
		["100.128.0.1", true],
		["2606:4700:4700::1111", true],
		["[2606:4700:4700::1111]", true],
		["2a00:1450:4001:80b::200e", true],
		["::ffff:8.8.8.8", true],
		["64:ff9b::808:808", true],
		// IPv4 refused
		["0.0.0.0", false],
		["0.1.2.3", false],
		["127.0.0.1", false],
		["127.255.255.254", false],
		["10.0.0.1", false],
		["172.16.0.1", false],
		["172.31.255.255", false],
		["192.168.1.1", false],
		["169.254.169.254", false],
		["100.64.0.1", false],
		["100.127.255.255", false],
		["192.0.0.1", false],
		["192.0.2.1", false],
		["198.18.0.1", false],
		["224.0.0.1", false],
		["239.255.255.250", false],
		["240.0.0.1", false],
		["255.255.255.255", false],
		// IPv6 refused
		["::", false],
		["::1", false],
		["[::1]", false],
		["fc00::1", false],
		["fd12:3456:789a::1", false],
		["fe80::1", false],
		["fe80::1%eth0", false],
		["ff02::1", false],
		["100::1", false],
		["2001:db8::1", false],
		["2001:0:4136:e378::1", false],
		// IPv6 embedding a refused IPv4 address
		["::ffff:127.0.0.1", false],
		["::ffff:7f00:1", false],
		["::ffff:169.254.169.254", false],
		["::ffff:10.0.0.1", false],
		["::127.0.0.1", false],
		["::10.0.0.1", false],
		["64:ff9b::a9fe:a9fe", false],
		["2002:7f00:1::", false],
		["2002:a9fe:a9fe::1", false],
		// not an IP
		["localhost", false],
		["example.com", false],
		["", false],
		["1.2.3", false],
	])("%s -> %s", (address, expected) => {
		expect(isPublicAddress(address)).toBe(expected);
	});
});
