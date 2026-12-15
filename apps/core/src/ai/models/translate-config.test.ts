import { describe, expect, it } from "vitest";

import { diffConfig, formatChange, translateConfig } from "./translate-config";
import type { ModelConfig, ModelConfigParameters } from "./types";

function model(parameters: ModelConfig["parameters"]): ModelConfig {
	return { name: "m", vendor: "openai", parameters };
}

const plain = model({});

describe("translateConfig", () => {
	it("clamps max_tokens to the target's range", () => {
		const target = model({ max_tokens: { min: 1, max: 32768 } });
		expect(translateConfig(plain, target, { max_tokens: 100000 })).toEqual({
			max_tokens: 32768,
		});
	});

	it("maps reasoning effort to the nearest allowed level", () => {
		const source = model({ reasoning_effort: { allowed: ["minimal", "low"] } });
		const target = model({ reasoning_effort: { allowed: ["none", "low", "medium", "high"] } });
		expect(translateConfig(source, target, { reasoning_effort: "minimal" })).toEqual({
			reasoning_effort: "low",
		});
		const tie = model({ reasoning_effort: { allowed: ["low", "high"] } });
		expect(translateConfig(source, tie, { reasoning_effort: "medium" })).toEqual({
			reasoning_effort: "low",
		});
	});

	it("carries the source's default effort when the prompt set none", () => {
		const highOnly = model({ reasoning_effort: { allowed: ["high"], default: "high" } });
		const target = model({
			reasoning_effort: { allowed: ["low", "medium", "high", "xhigh"], default: "medium" },
		});
		expect(translateConfig(highOnly, target, {})).toEqual({ reasoning_effort: "high" });
		const minimal = model({ reasoning_effort: { allowed: ["minimal", "low"], default: "minimal" } });
		expect(translateConfig(minimal, target, {})).toEqual({ reasoning_effort: "low" });
		// An effort the prompt did set is translated, not replaced by the default.
		expect(translateConfig(highOnly, target, { reasoning_effort: "medium" })).toEqual({
			reasoning_effort: "medium",
		});
	});

	it("falls back to none when it is the only level the target allows", () => {
		const source = model({ reasoning_effort: { allowed: ["low", "medium", "high"] } });
		const target = model({ reasoning_effort: { allowed: ["none"] } });
		expect(translateConfig(source, target, { reasoning_effort: "high" })).toEqual({
			reasoning_effort: "none",
		});
	});

	it("starts a non-reasoning prompt at the target's lowest effort", () => {
		const a = model({ reasoning_effort: { allowed: ["none", "low", "medium"] } });
		expect(translateConfig(plain, a, {})).toEqual({ reasoning_effort: "none" });
		const b = model({ reasoning_effort: { allowed: ["low", "medium", "high"] } });
		expect(translateConfig(plain, b, {})).toEqual({ reasoning_effort: "low" });
	});

	it("keeps a value the target allows", () => {
		const target = model({
			reasoning_effort: { allowed: ["low", "medium", "high"] },
			verbosity: { allowed: ["low", "medium", "high"] },
		});
		const source = model({ reasoning_effort: { allowed: ["medium"] } });
		const config: ModelConfigParameters = { reasoning_effort: "medium", verbosity: "high" };
		expect(translateConfig(source, target, config)).toEqual(config);
	});

	it("maps verbosity to the nearest allowed level", () => {
		const target = model({ verbosity: { allowed: ["low", "medium"] } });
		expect(translateConfig(plain, target, { verbosity: "high" })).toEqual({
			verbosity: "medium",
		});
	});

	it("leaves parameters the target does not declare, and other enums, in place", () => {
		const target = model({ response_format: { allowed: ["text"] } });
		const config: ModelConfigParameters = { temperature: 0.2, response_format: "json_object" };
		expect(translateConfig(plain, target, config)).toEqual(config);
	});

	it("treats null or empty config as no settings", () => {
		const target = model({ reasoning_effort: { allowed: ["low", "high"] } });
		expect(translateConfig(plain, plain, null)).toEqual({});
		expect(translateConfig(plain, target, undefined)).toEqual({ reasoning_effort: "low" });
	});

	it("does not mutate its input", () => {
		const target = model({
			max_tokens: { max: 10 },
			reasoning_effort: { allowed: ["low"] },
		});
		const config: ModelConfigParameters = { max_tokens: 100 };
		const result = translateConfig(plain, target, config);
		expect(config).toEqual({ max_tokens: 100 });
		expect(result).not.toBe(config);
	});
});

describe("diffConfig", () => {
	it("lists dropped, added and changed parameters only", () => {
		expect(
			diffConfig(
				{ temperature: 0.2, max_tokens: 100000, verbosity: "high" },
				{ max_tokens: 32768, verbosity: "high", reasoning_effort: "none" },
			),
		).toEqual([
			{ param: "max_tokens", from: 100000, to: 32768 },
			{ param: "reasoning_effort", from: undefined, to: "none" },
			{ param: "temperature", from: 0.2, to: undefined },
		]);
	});

	it("treats null before as empty and compares objects by value", () => {
		const tools = [{ name: "t", parameters: { type: "object" } }];
		expect(diffConfig(null, {})).toEqual([]);
		expect(diffConfig({ tools }, { tools: structuredClone(tools) })).toEqual([]);
	});
});

describe("formatChange", () => {
	it("renders changes, drops and additions", () => {
		expect(formatChange({ param: "max_tokens", from: 100000, to: 32768 })).toBe(
			"max_tokens: 100000 → 32768",
		);
		expect(formatChange({ param: "temperature", from: 0.2, to: undefined })).toBe(
			"temperature: 0.2 → (dropped)",
		);
		expect(formatChange({ param: "reasoning_effort", from: undefined, to: "none" })).toBe(
			"reasoning_effort: — → none",
		);
	});

	it("renders objects as JSON truncated to 80 characters", () => {
		const out = formatChange({ param: "tools", from: [{ name: "x".repeat(200) }], to: undefined });
		const from = out.slice("tools: ".length, out.indexOf(" → "));
		expect(from).toHaveLength(80);
		expect(from.startsWith('[{"name":"xxx')).toBe(true);
	});
});
