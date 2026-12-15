import { describe, expect, it } from "vitest";
import {
	keyId,
	liveRecipients,
	mergeModelGone,
	modelGoneObservations,
	type Observation,
	observe,
	qualifies,
	registryStatus,
	routeGroup,
} from "./routing";
import type { FailureGroup, ModelGoneGroup } from "./window";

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

// Real registry names: gpt-4o is deprecated (retires 2027-01-14), gpt-5-mini retired,
// gpt-6.1-terra current.
const goneGroup = (over: Partial<ModelGoneGroup> = {}): ModelGoneGroup => ({
	vendor: "OPENAI",
	model: "gpt-4o",
	errors: 3,
	genumErrors: 0,
	successes: 0,
	orgCount: 2,
	promptIds: [7],
	lastErrorAt: new Date("2026-12-15T10:00:00Z"),
	...over,
});

describe("registryStatus", () => {
	it("reads the registry lifecycle", () => {
		expect(registryStatus("OPENAI", "gpt-6.1-terra")).toEqual({ status: "current" });
		expect(registryStatus("OPENAI", "gpt-4o")).toEqual({
			status: "deprecated",
			retiresOn: "2027-01-14",
		});
		expect(registryStatus("OPENAI", "gpt-5-mini").status).toBe("retired");
		expect(registryStatus("OPENAI", "my-own-model")).toEqual({ status: "unknown" });
		expect(registryStatus("NOT_A_VENDOR", "gpt-4o")).toEqual({ status: "unknown" });
	});
});

describe("modelGoneObservations", () => {
	it("alerts on org-key 404s from two organizations for a deprecated model", () => {
		const [o, ...rest] = modelGoneObservations([goneGroup()]);
		expect(rest).toEqual([]);
		expect(o.key).toEqual({
			scope: "genum",
			organizationId: null,
			vendor: "OPENAI",
			kind: "provider_model_gone",
		});
		expect(o).toMatchObject({ errors: 3, successes: 0, promptIds: [7], qualifies: true });
		expect(o.sample).toContain("(deprecated, retires ");
		expect(o.sample).toBe(
			"gpt-4o (deprecated, retires 2027-01-14): 3 errors in 2 organizations. Ship .retired(...) with a replacement.",
		);
	});

	it("does not alert on one organization's own key alone", () => {
		// OpenAI answers a key lacking access to a model with the same 404 model_not_found.
		const [o] = modelGoneObservations([goneGroup({ orgCount: 1 })]);
		expect(o.qualifies).toBe(false);
	});

	it("alerts on one organization once Genum's own key failed too", () => {
		const [o] = modelGoneObservations([goneGroup({ orgCount: 1, genumErrors: 1 })]);
		expect(o.qualifies).toBe(true);
	});

	it("still needs the threshold, however many organizations", () => {
		const [o] = modelGoneObservations([goneGroup({ errors: 2, orgCount: 2, genumErrors: 2 })]);
		expect(o.qualifies).toBe(false);
	});

	it("names the uncapped organization count", () => {
		const [o] = modelGoneObservations([goneGroup({ errors: 40, orgCount: 25 })]);
		expect(o.sample).toContain("40 errors in 25 organizations.");
	});

	it("ignores a retired or unknown model", () => {
		expect(
			modelGoneObservations([
				goneGroup({ model: "gpt-5-mini" }),
				goneGroup({ model: "my-own-model" }),
			]),
		).toEqual([]);
	});

	it("does not alert while the model still succeeds elsewhere", () => {
		const [o] = modelGoneObservations([goneGroup({ successes: 1 })]);
		expect(o.qualifies).toBe(false);
	});

	it("groups models by vendor and judges each model on its own", () => {
		const [o] = modelGoneObservations([
			goneGroup({ errors: 1, promptIds: [1], lastErrorAt: new Date("2026-12-15T10:05:00Z") }),
			goneGroup({ model: "gpt-6.1-terra", errors: 3, promptIds: [1, 2] }),
		]);
		expect(o).toMatchObject({ errors: 4, qualifies: true, promptIds: [1, 2] });
		expect(o.lastErrorAt).toEqual(new Date("2026-12-15T10:05:00Z"));
		expect(o.sample).toContain("; gpt-6.1-terra (current): 3 errors in 2 organizations.");
	});
});

describe("mergeModelGone", () => {
	const genumGone = (over: Partial<Observation> = {}): Observation => ({
		key: { scope: "genum", organizationId: null, vendor: "OPENAI", kind: "provider_model_gone" },
		errors: 3,
		successes: 0,
		promptIds: [],
		sample: "genum key sample",
		lastErrorAt: null,
		qualifies: true,
		...over,
	});

	it("replaces the Genum-key observation of the same vendor", () => {
		const extra = modelGoneObservations([goneGroup()]);
		const merged = mergeModelGone([genumGone(), observe([group()], SYSTEM)[0]], extra);
		const gone = merged.filter((o) => keyId(o.key) === "genum:-:OPENAI:provider_model_gone");
		expect(gone).toHaveLength(1);
		expect(gone[0].sample).toBe(extra[0].sample);
		expect(merged).toHaveLength(2);
	});

	it("adds a qualifying extra no observation has", () => {
		const extra = modelGoneObservations([goneGroup()]);
		expect(mergeModelGone([], extra)).toEqual(extra);
	});

	it("keeps the observation when the extra does not qualify", () => {
		const extra = [genumGone({ qualifies: false, sample: "extra" })];
		expect(mergeModelGone([genumGone()], extra)[0].sample).toBe("genum key sample");
		expect(mergeModelGone([], extra)).toEqual(extra);
	});
});
