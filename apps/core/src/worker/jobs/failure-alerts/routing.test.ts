import { describe, expect, it } from "vitest";
import { keyId, liveRecipients, observe, qualifies, routeGroup } from "./routing";
import type { FailureGroup } from "./window";

const SYSTEM = 1;

const group = (over: Partial<FailureGroup> = {}): FailureGroup => ({
	orgId: 4,
	source: "api",
	keyOwner: "org",
	vendor: "OPENAI",
	kind: "provider_auth",
	errors: 5,
	successes: 0,
	promptIds: [],
	sample: "",
	lastErrorAt: new Date("2026-12-15T10:00:00Z"),
	...over,
});

describe("qualifies", () => {
	it.each([
		[5, 20, true],
		[5, 21, false],
		[4, 0, true],
		[3, 0, true],
		[2, 0, false],
		[3, 1, false],
		[1, 4000, false],
		[1000, 4000, true],
	])("errors=%i successes=%i -> %s", (errors, successes, expected) => {
		expect(qualifies(errors, successes)).toBe(expected);
	});
});

describe("routeGroup", () => {
	it("a Genum-key billing failure from the playground goes to genum", () => {
		expect(
			routeGroup(group({ keyOwner: "genum", kind: "provider_billing", source: "ui" }), SYSTEM),
		).toEqual({ scope: "genum", organizationId: null, vendor: "OPENAI", kind: "provider_billing" });
	});

	it("a Genum-key rate limit from api goes to the org", () => {
		expect(routeGroup(group({ keyOwner: "genum", kind: "rate_limited" }), SYSTEM)).toEqual({
			scope: "org",
			organizationId: 4,
			vendor: "OPENAI",
			kind: "rate_limited",
		});
	});

	it("a system-organization failure from the playground goes to system", () => {
		expect(
			routeGroup(group({ orgId: SYSTEM, source: "ui", kind: "provider_error" }), SYSTEM),
		).toEqual({ scope: "system", organizationId: null, vendor: "OPENAI", kind: "provider_error" });
	});

	it("an org failure from a testcase is not alerted", () => {
		expect(routeGroup(group({ source: "testcase" }), SYSTEM)).toBeNull();
	});

	it("an org failure from the playground is not alerted", () => {
		expect(routeGroup(group({ source: "ui" }), SYSTEM)).toBeNull();
	});

	it("a Genum-key no_provider_key goes to genum", () => {
		expect(routeGroup(group({ keyOwner: "genum", kind: "no_provider_key" }), SYSTEM)).toEqual({
			scope: "genum",
			organizationId: null,
			vendor: "OPENAI",
			kind: "no_provider_key",
		});
	});

	it("without a system organization, an api row goes to the org", () => {
		expect(routeGroup(group({ orgId: 1 }), null)).toEqual({
			scope: "org",
			organizationId: 1,
			vendor: "OPENAI",
			kind: "provider_auth",
		});
	});
});

describe("keyId", () => {
	it("joins the key with a dash for a null organization", () => {
		expect(keyId({ scope: "genum", organizationId: null, vendor: "OPENAI", kind: "x" })).toBe(
			"genum:-:OPENAI:x",
		);
		expect(keyId({ scope: "org", organizationId: 4, vendor: "OPENAI", kind: "x" })).toBe(
			"org:4:OPENAI:x",
		);
	});
});

describe("observe", () => {
	it("sums a Genum outage across organizations", () => {
		const groups = Array.from({ length: 40 }, (_, i) =>
			group({
				orgId: i + 2,
				keyOwner: "genum",
				kind: "no_provider_key",
				source: "api",
				errors: 2,
				successes: 0,
				vendor: "OPENAI",
			}),
		);
		const obs = observe(groups, SYSTEM);
		expect(obs).toHaveLength(1);
		expect(obs[0]).toMatchObject({
			key: { scope: "genum", organizationId: null, vendor: "OPENAI", kind: "no_provider_key" },
			errors: 80,
			successes: 0,
			qualifies: true,
		});
	});

	it("keeps playground-only failures out of org incidents", () => {
		expect(observe([group({ source: "ui", errors: 50 })], SYSTEM)).toEqual([]);
	});

	it("unions prompts up to 10, keeps the first sample and the latest error", () => {
		const a = group({
			orgId: 2,
			keyOwner: "genum",
			kind: "provider_auth",
			promptIds: [1, 2, 3, 4, 5, 6],
			sample: "",
			lastErrorAt: new Date("2026-12-15T10:01:00Z"),
		});
		const b = group({
			orgId: 3,
			keyOwner: "genum",
			kind: "provider_auth",
			promptIds: [5, 6, 7, 8, 9, 10, 11, 12],
			sample: "first",
			lastErrorAt: new Date("2026-12-15T10:03:00Z"),
		});
		const c = group({
			orgId: 5,
			keyOwner: "genum",
			kind: "provider_auth",
			sample: "second",
			lastErrorAt: new Date("2026-12-15T10:02:00Z"),
		});
		const [o] = observe([a, b, c], SYSTEM);
		expect(o.promptIds).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(o.sample).toBe("first");
		expect(o.lastErrorAt?.toISOString()).toBe("2026-12-15T10:03:00.000Z");
	});

	it("judges the threshold on the sums", () => {
		const [o] = observe(
			[group({ errors: 2, successes: 0 }), group({ kind: "provider_auth", errors: 2, successes: 30 })],
			SYSTEM,
		);
		expect(o).toMatchObject({ errors: 4, successes: 30, qualifies: false });
	});
});

describe("liveRecipients", () => {
	it("drops closed accounts and duplicates", () => {
		expect(liveRecipients(["a@x.io", "erased-7@erased.invalid", "a@x.io", "b@x.io"])).toEqual([
			"a@x.io",
			"b@x.io",
		]);
	});
});
