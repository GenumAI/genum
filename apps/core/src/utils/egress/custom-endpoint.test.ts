import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from "vitest";

const instance = vi.hoisted(() => ({ type: "cloud" as "cloud" | "local" }));
vi.mock("@/env", () => ({
	env: {
		get INSTANCE_TYPE() {
			return instance.type;
		},
	},
}));

import {
	assertCustomEndpointAllowed,
	customEndpointFetch,
	CustomEndpointRejectedError,
	publicProviderError,
	PROVIDER_UNREACHABLE,
} from "./custom-endpoint";

function fakeLookup(addresses: string[]) {
	return ((_host: string, _opts: unknown, cb: (e: null, a: unknown[]) => void) =>
		cb(
			null,
			addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
		)) as never;
}

describe("assertCustomEndpointAllowed", () => {
	beforeEach(() => {
		instance.type = "cloud";
	});

	it("accepts a public https endpoint on cloud", async () => {
		await expect(
			assertCustomEndpointAllowed("https://api.example.com/v1", fakeLookup(["93.184.216.34"])),
		).resolves.toBeUndefined();
	});

	it.each([
		["ftp://api.example.com/v1", "http or https"],
		["https://user:pass@api.example.com/v1", "user name or password"],
		["http://127.0.0.1:11434/v1", "public internet address"],
		["http://[::1]:8080/v1", "public internet address"],
		["http://169.254.169.254/latest", "public internet address"],
		["http://[::ffff:10.0.0.1]/v1", "public internet address"],
	])("refuses %s on cloud", async (url, message) => {
		await expect(assertCustomEndpointAllowed(url, fakeLookup(["93.184.216.34"]))).rejects.toThrow(
			message,
		);
	});

	it("refuses a hostname when any resolved address is internal", async () => {
		await expect(
			assertCustomEndpointAllowed(
				"https://rebind.example.com/v1",
				fakeLookup(["93.184.216.34", "10.0.0.5"]),
			),
		).rejects.toBeInstanceOf(CustomEndpointRejectedError);
	});

	it("refuses a hostname that does not resolve", async () => {
		const failing = ((_h: string, _o: unknown, cb: (e: Error) => void) =>
			cb(new Error("ENOTFOUND"))) as never;
		await expect(
			assertCustomEndpointAllowed("https://nope.invalid/v1", failing),
		).rejects.toThrow("could not be resolved");
	});

	it("allows localhost and LAN on a self-hosted instance", async () => {
		instance.type = "local";
		await expect(
			assertCustomEndpointAllowed("http://localhost:11434/v1", fakeLookup(["127.0.0.1"])),
		).resolves.toBeUndefined();
		await expect(assertCustomEndpointAllowed("http://192.168.1.20:1234/v1")).resolves.toBeUndefined();
	});
});

describe("customEndpointFetch", () => {
	let server: Server;
	let port: number;

	beforeAll(async () => {
		server = createServer((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end('{"ok":true}');
		});
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		port = (server.address() as AddressInfo).port;
	});
	afterAll(() => {
		server.close();
	});

	it("is the global fetch on a self-hosted instance", () => {
		instance.type = "local";
		expect(customEndpointFetch()).toBeUndefined();
	});

	it("refuses to connect to a loopback IP literal on cloud", async () => {
		instance.type = "cloud";
		const guarded = customEndpointFetch();
		expect(guarded).toBeDefined();
		const err = await guarded?.(`http://127.0.0.1:${port}/models`).catch((e) => e);
		expect(err).toBeInstanceOf(Error);
		expect(publicProviderError(err)).toContain("public internet address");
	});

	it("refuses to connect to a hostname that resolves to loopback on cloud", async () => {
		instance.type = "cloud";
		const err = await customEndpointFetch()?.(`http://localhost:${port}/models`).catch((e) => e);
		expect(err).toBeInstanceOf(Error);
		expect(publicProviderError(err)).toContain("public internet address");
	});
});

describe("publicProviderError", () => {
	it("hides upstream text on cloud and keeps the status code", () => {
		instance.type = "cloud";
		const upstream = Object.assign(new Error("401 internal banner"), { status: 401 });
		expect(publicProviderError(upstream)).toBe(`${PROVIDER_UNREACHABLE} (HTTP 401)`);
		expect(publicProviderError(new Error("Connection error."))).toBe(PROVIDER_UNREACHABLE);
	});

	it("passes the upstream message through on a self-hosted instance", () => {
		instance.type = "local";
		expect(publicProviderError(new Error("401 bad key"))).toBe("401 bad key");
	});
});
