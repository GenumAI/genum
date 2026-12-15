import { describe, it, expect, afterEach, vi } from "vitest";
import { AiVendor } from "@/prisma";
import { longContextPricing, type PriceContext } from "./builder";
import { getEffectivePrices, withCachePrices } from "./pricing";
import { ALL_MODELS, isDeepSeekPeak } from "./vendors";

/** 2026-08-25 is a Monday; 2026-08-29 a Saturday. */
const MONDAY = "2026-08-25";
const SATURDAY = "2026-08-29";

function at(day: string, time: string) {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(`${day}T${time}Z`));
}

function row(vendor: AiVendor, name: string, promptPrice: number, completionPrice: number) {
	return { vendor, name, promptPrice, completionPrice };
}

describe("DeepSeek time-of-day pricing", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	describe("isDeepSeekPeak", () => {
		it("is peak inside the first weekday window", () => {
			expect(isDeepSeekPeak(new Date(`${MONDAY}T02:30:00Z`))).toBe(true);
		});

		it("is peak inside the second weekday window", () => {
			expect(isDeepSeekPeak(new Date(`${MONDAY}T09:59:00Z`))).toBe(true);
		});

		it("is off-peak in the gap between the two windows", () => {
			expect(isDeepSeekPeak(new Date(`${MONDAY}T05:00:00Z`))).toBe(false);
		});

		it("is off-peak outside both windows", () => {
			expect(isDeepSeekPeak(new Date(`${MONDAY}T18:00:00Z`))).toBe(false);
		});

		it("treats a window's end hour as off-peak", () => {
			expect(isDeepSeekPeak(new Date(`${MONDAY}T04:00:00Z`))).toBe(false);
		});

		it("treats a window's start hour as peak", () => {
			expect(isDeepSeekPeak(new Date(`${MONDAY}T01:00:00Z`))).toBe(true);
		});

		it("is off-peak all weekend, even during a weekday peak window", () => {
			expect(isDeepSeekPeak(new Date(`${SATURDAY}T02:30:00Z`))).toBe(false);
		});
	});

	describe("getEffectivePrices", () => {
		it("bills DeepSeek at the peak rate during a peak window", () => {
			at(MONDAY, "02:30:00");

			expect(getEffectivePrices(row(AiVendor.DEEPSEEK, "deepseek-v4-pro", 1.32, 3.96))).toEqual({
				prompt: 1.32,
				completion: 3.96,
				cacheRead: 0.044,
				cacheWrite: 1.32,
			});
		});

		it("halves DeepSeek prices off-peak, cache hits included", () => {
			at(MONDAY, "18:00:00");

			expect(getEffectivePrices(row(AiVendor.DEEPSEEK, "deepseek-v4-pro", 1.32, 3.96))).toEqual({
				prompt: 0.66,
				completion: 1.98,
				cacheRead: 0.022,
				cacheWrite: 0.66,
			});
			expect(
				getEffectivePrices(row(AiVendor.DEEPSEEK, "deepseek-v4-flash", 0.44, 1.32)),
			).toEqual({ prompt: 0.22, completion: 0.66, cacheRead: 0.22, cacheWrite: 0.22 });
		});

		it("ignores the prices passed in for a model that carries a modifier", () => {
			at(MONDAY, "18:00:00");

			// Stale DB prices must not leak into the bill for a modifier-backed model.
			expect(getEffectivePrices(row(AiVendor.DEEPSEEK, "deepseek-v4-flash", 99, 99))).toEqual({
				prompt: 0.22,
				completion: 0.66,
				cacheRead: 0.22,
				cacheWrite: 0.22,
			});
		});
	});

	describe("getEffectivePrices for flat-priced models", () => {
		it("takes base prices from the row and the cache read price from the registry", () => {
			expect(getEffectivePrices(row(AiVendor.OPENAI, "gpt-4o", 2.5, 10))).toEqual({
				prompt: 2.5,
				completion: 10,
				cacheRead: 1.25,
				cacheWrite: 2.5,
			});
		});

		it("takes Anthropic's cache write price from the registry", () => {
			expect(getEffectivePrices(row(AiVendor.ANTHROPIC, "claude-sonnet-4-5", 3, 15))).toEqual({
				prompt: 3,
				completion: 15,
				cacheRead: 0.3,
				cacheWrite: 3.75,
			});
		});

		it("takes OpenAI's GPT-5.6 cache write price from the registry", () => {
			expect(getEffectivePrices(row(AiVendor.OPENAI, "gpt-5.6-terra", 2, 12))).toEqual({
				prompt: 2,
				completion: 12,
				cacheRead: 0.2,
				cacheWrite: 2.5,
			});
			expect(getEffectivePrices(row(AiVendor.OPENAI, "gpt-5.6-luna", 0.2, 1.2))).toEqual({
				prompt: 0.2,
				completion: 1.2,
				cacheRead: 0.02,
				cacheWrite: 0.25,
			});
		});

		it("bills cache tokens at the prompt price where the vendor publishes no cache price", () => {
			expect(getEffectivePrices(row(AiVendor.OPENAI, "o3-pro", 20, 80))).toEqual({
				prompt: 20,
				completion: 80,
				cacheRead: 20,
				cacheWrite: 20,
			});
		});

		it("falls back to the row's prices for a model absent from the registry", () => {
			expect(
				getEffectivePrices(row(AiVendor.CUSTOM_OPENAI_COMPATIBLE, "some-custom-model", 1, 2)),
			).toEqual({ prompt: 1, completion: 2, cacheRead: 1, cacheWrite: 1 });
		});

		it("does not match a model name belonging to a different vendor", () => {
			expect(getEffectivePrices(row(AiVendor.ANTHROPIC, "deepseek-v4-flash", 7, 8))).toEqual({
				prompt: 7,
				completion: 8,
				cacheRead: 7,
				cacheWrite: 7,
			});
		});
	});
});

describe("registry cache prices", () => {
	it("lists every cache read below its own model's prompt price", () => {
		for (const model of ALL_MODELS) {
			if (model.cacheReadPrice !== undefined) {
				expect(model.cacheReadPrice, model.name).toBeLessThan(model.promptPrice);
			}
		}
	});

	it("lists every cache write at or above its own model's prompt price", () => {
		for (const model of ALL_MODELS) {
			if (model.cacheWritePrice !== undefined) {
				expect(model.cacheWritePrice, model.name).toBeGreaterThanOrEqual(model.promptPrice);
			}
		}
	});
});

describe("withCachePrices", () => {
	it("attaches the registry's cache prices and keeps every other field", () => {
		expect(withCachePrices({ id: 7, vendor: AiVendor.OPENAI, name: "gpt-4o" })).toEqual({
			id: 7,
			vendor: AiVendor.OPENAI,
			name: "gpt-4o",
			cacheReadPrice: 1.25,
			cacheWritePrice: null,
		});
	});

	it("attaches null, never zero, for a model absent from the registry", () => {
		expect(
			withCachePrices({ vendor: AiVendor.CUSTOM_OPENAI_COMPATIBLE, name: "some-custom-model" }),
		).toMatchObject({ cacheReadPrice: null, cacheWritePrice: null });
	});
});

describe("price context", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("bills the long-context tier only above the threshold", () => {
		const modifier = longContextPricing(
			{ prompt: 0.1, completion: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
			272_000,
			{ prompt: 2, completion: 1.5 },
		);

		expect(modifier({ at: new Date(), inputTokens: 272_000 })).toEqual({
			prompt: 0.1,
			completion: 0.5,
			cacheRead: 0.01,
			cacheWrite: 0.125,
		});
		expect(modifier({ at: new Date(), inputTokens: 272_001 })).toEqual({
			prompt: 0.2,
			completion: 0.75,
			cacheRead: 0.02,
			cacheWrite: 0.25,
		});
	});

	it("keeps time-of-day pricing independent of tokens", () => {
		const peak = new Date(`${MONDAY}T02:30:00Z`);
		const model = row(AiVendor.DEEPSEEK, "deepseek-v4-pro", 1.32, 3.96);

		expect(getEffectivePrices(model, { at: peak, inputTokens: 1_000 })).toEqual(
			getEffectivePrices(model, { at: peak, inputTokens: 500_000 }),
		);
		expect(getEffectivePrices(model, { at: peak, inputTokens: 1_000 }).prompt).toBe(1.32);
	});

	it("defaults a missing context to now and zero tokens", () => {
		at(MONDAY, "18:00:00");

		expect(getEffectivePrices(row(AiVendor.DEEPSEEK, "deepseek-v4-pro", 1.32, 3.96))).toEqual({
			prompt: 0.66,
			completion: 1.98,
			cacheRead: 0.022,
			cacheWrite: 0.66,
		});
	});

	it("bills a non-finite or missing token count at the base rate", () => {
		const base = { prompt: 0.1, completion: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };
		const modifier = longContextPricing(base, 272_000, { prompt: 2, completion: 1.5 });
		const at = new Date();

		expect(modifier({ at, inputTokens: Number.NaN })).toEqual(base);
		expect(modifier({ at, inputTokens: Number.POSITIVE_INFINITY })).toEqual(base);
		expect(modifier({ at, inputTokens: undefined as unknown as number })).toEqual(base);
		expect(modifier({ at } as unknown as PriceContext)).toEqual(base);
	});

	it("gpt-6-luna bills a 300K-token prompt at the long-context rate", () => {
		const model = {
			vendor: AiVendor.OPENAI,
			name: "gpt-6-luna",
			promptPrice: 0.1,
			completionPrice: 0.5,
		};

		expect(getEffectivePrices(model, { at: new Date(), inputTokens: 300_000 })).toEqual({
			prompt: 0.2,
			completion: 0.75,
			cacheRead: 0.02,
			cacheWrite: 0.25,
		});
		expect(getEffectivePrices(model, { at: new Date(), inputTokens: 272_000 }).prompt).toBe(
			0.1,
		);
	});

	it("claude-haiku-5-5 bills a 150K-token prompt at 5x", () => {
		const model = {
			vendor: AiVendor.ANTHROPIC,
			name: "claude-haiku-5-5",
			promptPrice: 0.1,
			completionPrice: 0.5,
		};

		expect(getEffectivePrices(model, { at: new Date(), inputTokens: 150_000 })).toEqual({
			prompt: 0.5,
			completion: 2.5,
			cacheRead: 0.05,
			cacheWrite: 0.625,
		});
		expect(getEffectivePrices(model, { at: new Date(), inputTokens: 100_000 }).prompt).toBe(
			0.1,
		);
	});

	it.each([
		["gpt-6-astra", 10, 50],
		["gpt-6.1-sol", 2, 10],
	])("%s bills over 272K tokens at 2x input and 1.5x output", (name, prompt, completion) => {
		const model = {
			vendor: AiVendor.OPENAI,
			name,
			promptPrice: prompt,
			completionPrice: completion,
		};
		const long = getEffectivePrices(model, { at: new Date(), inputTokens: 300_000 });

		expect(long.prompt).toBe(prompt * 2);
		expect(long.completion).toBe(completion * 1.5);
	});
	// [name, prompt, completion, cacheRead, cacheWrite] as listed on OpenAI's model pages (and, for
	// gpt-5.6-sol, its pricing page).
	const OPENAI_LISTED: [string, number, number, number | undefined, number | undefined][] = [
		["gpt-6.3-astra", 8, 40, 0.4, 10],
		["gpt-6.2-astra", 8, 40, 0.4, 10],
		["gpt-6.2-sol", 2, 10, 0.1, 2.5],
		["gpt-6.1-terra", 1, 5, 0.05, 1.25],
		["gpt-6-sol", 2, 10, 0.2, 2.5],
		["gpt-5.6-sol", 5, 30, 0.5, 6.25],
		["gpt-5.4-pro", 30, 180, undefined, undefined],
		["gpt-5.2-pro", 21, 168, undefined, undefined],
	];

	it.each(OPENAI_LISTED)(
		"lists %s at OpenAI's published price",
		(name, promptPrice, completionPrice, cacheReadPrice, cacheWritePrice) => {
			const listed = ALL_MODELS.find((m) => m.vendor === AiVendor.OPENAI && m.name === name);

			expect(listed).toBeDefined();
			expect(listed).toMatchObject({ promptPrice, completionPrice });
			expect(listed?.cacheReadPrice).toBe(cacheReadPrice);
			expect(listed?.cacheWritePrice).toBe(cacheWritePrice);
		},
	);

	it.each([
		["gpt-6.3-astra", 16, 60, 0.8, 20],
		["gpt-6.2-astra", 16, 60, 0.8, 20],
		["gpt-6.2-sol", 4, 15, 0.2, 5],
		["gpt-6.1-terra", 2, 7.5, 0.1, 2.5],
		["gpt-6-sol", 4, 15, 0.4, 5],
		["gpt-5.6-sol", 10, 45, 1, 12.5],
		["gpt-5.6-terra", 4, 18, 0.4, 5],
		["gpt-5.6-luna", 0.4, 1.8, 0.04, 0.5],
		["gpt-5.5", 10, 45, 1, 10],
		["gpt-5.5-pro", 60, 270, 60, 60],
		["gpt-5.4", 5, 22.5, 0.5, 5],
		["gpt-5.4-pro", 60, 270, 60, 60],
	])("%s bills a 300K-token prompt at the long-context rate", (name, p, c, cr, cw) => {
		const listed = ALL_MODELS.find((m) => m.vendor === AiVendor.OPENAI && m.name === name);
		if (!listed) throw new Error(`${name} is not registered`);

		const long = getEffectivePrices(listed, { at: new Date(), inputTokens: 300_000 });
		const short = getEffectivePrices(listed, { at: new Date(), inputTokens: 272_000 });

		// Multiplying decimals (1.2 * 1.5) is not exact; compare to the cent-per-million.
		expect(long.prompt).toBeCloseTo(p, 9);
		expect(long.completion).toBeCloseTo(c, 9);
		expect(long.cacheRead).toBeCloseTo(cr ?? 0, 9);
		expect(long.cacheWrite).toBeCloseTo(cw ?? 0, 9);
		expect(short.prompt).toBe(p / 2);
	});
});
