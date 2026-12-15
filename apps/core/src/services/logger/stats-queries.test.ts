import { describe, it, expect, vi, beforeEach } from "vitest";

const clickhouse = vi.hoisted(() => ({ insert: vi.fn(), query: vi.fn() }));

vi.mock("@clickhouse/client", () => ({
	createClient: () => clickhouse,
}));

vi.mock("@/env", () => ({
	env: {
		NODE_ENV: "test",
		CLICKHOUSE_URL: "http://localhost:8123",
		CLICKHOUSE_DB: "genum",
		CLICKHOUSE_USER: "default",
		CLICKHOUSE_PASSWORD: "",
	},
}));

vi.mock("@/services/sentry/init", () => ({
	captureSentryException: vi.fn(),
	captureSentryMessage: vi.fn(),
}));

import {
	getOrganizationDailyUsageStats,
	getProjectUsageStats,
	getProjectUsageWithDailyStats,
} from "./stats-queries";

const rows = (data: unknown[]) => ({ json: async () => data });

describe("daily usage buckets", () => {
	beforeEach(() => {
		clickhouse.query.mockReset();
		// Only the daily query returns rows; every other aggregate is empty.
		clickhouse.query.mockImplementation(async ({ query }: { query: string }) =>
			rows(
				query.includes("toDate(timestamp")
					? [{ date: "2026-12-14", total_requests: 250, total_tokens_sum: 9, total_cost: 0.35 }]
					: [],
			),
		);
	});

	// Dec 12 00:00 to Dec 14 23:59:59 in Berlin.
	const from = new Date("2026-12-11T23:00:00Z");
	const to = new Date("2026-12-14T22:59:59Z");

	it("groups a project's runs by the viewer's day and fills the window in that zone", async () => {
		const stats = await getProjectUsageWithDailyStats(3, 975, from, to, "Europe/Berlin");

		const daily = clickhouse.query.mock.calls.find(([q]) => q.query.includes("toDate(timestamp"));
		expect(daily?.[0].query).toContain("toDate(timestamp, {timeZone:String})");
		expect(daily?.[0].query_params.timeZone).toBe("Europe/Berlin");

		expect(stats.daily_stats.map((d) => d.date)).toEqual([
			"2026-12-12",
			"2026-12-13",
			"2026-12-14",
		]);
		// Today, in Berlin, is where the night's runs land.
		expect(stats.daily_stats[2]).toMatchObject({ total_requests: 250, total_cost: 0.35 });
		expect(stats.from_date).toBe("2026-12-12");
		expect(stats.to_date).toBe("2026-12-14");
	});

	it("keeps UTC days when no zone is given", async () => {
		const stats = await getProjectUsageWithDailyStats(3, 975, from, to);

		const daily = clickhouse.query.mock.calls.find(([q]) => q.query.includes("toDate(timestamp"));
		expect(daily?.[0].query_params.timeZone).toBe("UTC");
		expect(stats.daily_stats.map((d) => d.date)).toEqual([
			"2026-12-11",
			"2026-12-12",
			"2026-12-13",
			"2026-12-14",
		]);
	});

	it("groups an organization's runs by the viewer's day", async () => {
		const stats = await getOrganizationDailyUsageStats(3, [975], from, to, "Europe/Berlin");

		expect(clickhouse.query.mock.calls[0][0].query_params.timeZone).toBe("Europe/Berlin");
		expect(stats.map((d) => d.date)).toEqual(["2026-12-14"]);
	});
});

describe("stats ignore LOG_CONTENT_RETENTION_DAYS", () => {
	it("counts runs older than any content cutoff: the window starts where the caller asked", async () => {
		clickhouse.query.mockReset();
		clickhouse.query.mockResolvedValue(rows([]));
		const from = new Date("2025-01-01T00:00:00.000Z");

		await getProjectUsageStats(3, 975, from, new Date("2026-12-15T00:00:00.000Z"));

		const [{ query, query_params }] = clickhouse.query.mock.calls[0];
		expect(query.match(/timestamp >= /g)).toHaveLength(1);
		expect(Object.values(query_params)).toContain("2025-01-01 00:00:00.000");
	});
});
