import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/logger/client", () => ({
	clickhouseClient: { query: vi.fn() },
	CLICKHOUSE_TABLES: { LOGS: "logs" },
}));

import { clickhouseClient } from "@/services/logger/client";
import { ACTIVE_WINDOW_DAYS, activeOrgsSql, queryActiveOrgs } from "./activity";

const query = vi.mocked(clickhouseClient.query);

describe("activeOrgsSql", () => {
	const sql = activeOrgsSql("logs");

	it("bounds the window at 90 days, before the organization filter", () => {
		expect(ACTIVE_WINDOW_DAYS).toBe(90);
		expect(sql).toContain("timestamp >= now64(3) - INTERVAL 90 DAY");
		expect(sql.indexOf("timestamp >=")).toBeLessThan(sql.indexOf("orgId IN"));
	});

	it("takes the ids as a parameter and groups by organization", () => {
		expect(sql).toContain("orgId IN {ids: Array(UInt32)}");
		expect(sql).toMatch(/GROUP BY orgId\s*$/);
		expect(sql).toContain("FROM logs");
	});
});

describe("queryActiveOrgs", () => {
	beforeEach(() => vi.clearAllMocks());

	it("passes the ids and the signal, and returns the active set", async () => {
		query.mockResolvedValue({
			json: async () => [{ orgId: 4 }, { orgId: "7" }],
		} as never);
		const signal = new AbortController().signal;
		const active = await queryActiveOrgs([4, 5, 7], signal);
		expect(active).toEqual(new Set([4, 7]));
		expect(query).toHaveBeenCalledTimes(1);
		expect(query.mock.calls[0][0]).toMatchObject({
			query_params: { ids: [4, 5, 7] },
			abort_signal: signal,
		});
	});

	it("does not query for no candidates", async () => {
		expect(await queryActiveOrgs([], new AbortController().signal)).toEqual(new Set());
		expect(query).not.toHaveBeenCalled();
	});
});
