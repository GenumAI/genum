import { describe, expect, it } from "vitest";
import { contentExpiredBefore } from "./expiry";

const now = new Date("2027-03-01T00:00:00Z");
const D = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe("contentExpiredBefore", () => {
	it("null without epochs", () => {
		expect(contentExpiredBefore([], now)).toBeNull();
	});

	it("null while only forever", () => {
		expect(contentExpiredBefore([{ days: null, effectiveAt: D(100) }], now)).toBeNull();
	});

	it("rolling cutoff while on", () => {
		expect(contentExpiredBefore([{ days: 30, effectiveAt: D(5) }], now)).toEqual(D(30));
	});

	it("a shrink keeps its mark after the value grows again", () => {
		const epochs = [
			{ days: 90, effectiveAt: D(200) },
			{ days: 30, effectiveAt: D(100) },
			{ days: 90, effectiveAt: D(10) },
		];
		expect(contentExpiredBefore(epochs, now)).toEqual(D(40));
	});

	it("removal keeps the earlier mark", () => {
		const epochs = [
			{ days: 30, effectiveAt: D(100) },
			{ days: null, effectiveAt: D(50) },
		];
		expect(contentExpiredBefore(epochs, now)).toEqual(D(80));
	});
});
