import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/database/db", () => ({ db: { logRetention: { list: vi.fn() } } }));

import { db } from "@/database/db";
import { contentExpiredBefore } from "./expiry";
import { getLogRetention } from "./state";

const list = vi.mocked(db.logRetention.list);
const now = new Date("2027-03-01T00:00:00Z");
const D = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe("getLogRetention", () => {
	beforeEach(() => vi.clearAllMocks());

	it("no epochs: view null, nothing expired", async () => {
		list.mockResolvedValue([]);
		const r = await getLogRetention(now);
		expect(r.view).toBeNull();
		expect(r.isExpired(D(3000))).toBe(false);
	});

	it("flags only rows older than contentExpiredBefore", async () => {
		list.mockResolvedValue([{ id: 1, days: 30, effectiveAt: D(60) }]);
		const r = await getLogRetention(now);
		expect(r.isExpired(D(31))).toBe(true);
		expect(r.isExpired(D(29))).toBe(false);
	});

	it("view reports the latest epoch", async () => {
		const epochs = [
			{ id: 1, days: 30, effectiveAt: D(100) },
			{ id: 2, days: null, effectiveAt: D(50) },
		];
		list.mockResolvedValue(epochs);
		const r = await getLogRetention(now);
		expect(r.view).toEqual({
			days: null,
			since: D(50),
			contentExpiredBefore: contentExpiredBefore(epochs, now),
		});
		expect(r.view?.contentExpiredBefore).toEqual(D(80));
	});

	it("reads the history once per call", async () => {
		list.mockResolvedValue([]);
		await getLogRetention(now);
		expect(list).toHaveBeenCalledTimes(1);
	});
});
