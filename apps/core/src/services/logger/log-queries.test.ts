import { describe, it, expect, vi, beforeEach } from "vitest";

const clickhouse = vi.hoisted(() => ({ query: vi.fn() }));

// `client.ts` pulls in `env.ts`'s Zod validation; this suite runs without an environment.
vi.mock("./client", () => ({ CLICKHOUSE_TABLES: { LOGS: "logs" }, clickhouseClient: clickhouse }));

import { getProjectLogs, getPromptLogs, transformRowToLogListEntry } from "./log-queries";
import type { ClickHouseLogListRow } from "./types";

const row = (over: Partial<ClickHouseLogListRow>) =>
	({
		log_id: "1",
		timestamp: "2026-09-07 15:41:25.368",
		source: "api",
		log_lvl: "SUCCESS",
		log_type: "prs",
		description: null,
		error_kind: "other",
		key_owner: "",
		...over,
	}) as unknown as ClickHouseLogListRow;

describe("transformRowToLogListEntry error_kind", () => {
	it("hides the column DEFAULT on a successful row", () => {
		expect(transformRowToLogListEntry(row({})).error_kind).toBeUndefined();
	});

	it("exposes the kind on an error row", () => {
		const entry = transformRowToLogListEntry(
			row({ log_lvl: "ERROR", error_kind: "provider_auth" }),
		);
		expect(entry.error_kind).toBe("provider_auth");
	});

	it("leaves an error row without a kind undefined", () => {
		expect(
			transformRowToLogListEntry(row({ log_lvl: "ERROR", error_kind: "" })).error_kind,
		).toBeUndefined();
	});
});

describe("log lists hide rows whose content may have expired", () => {
	const cutoff = new Date("2026-11-15T00:00:00.000Z");
	const early = new Date("2026-10-01T00:00:00.000Z");
	const to = new Date("2026-12-15T00:00:00.000Z");

	beforeEach(() => {
		clickhouse.query.mockReset();
		clickhouse.query.mockResolvedValue({ json: async () => [] });
	});

	/** Both the COUNT and the page read the same lower bound, so pagination stays right. */
	const lowerBoundsSent = () =>
		clickhouse.query.mock.calls.map(([arg]) => {
			const q = arg as { query: string; query_params: Record<string, unknown> };
			const name = q.query.match(/timestamp >= \{(param_\d+): DateTime64\(3\)\}/)?.[1];
			return name ? q.query_params[name] : undefined;
		});

	it("applies the cutoff to the project list's count and page", async () => {
		await getProjectLogs(1, 2, 1, 10, { fromDate: early, toDate: to, contentKeptFrom: cutoff });
		expect(lowerBoundsSent()).toEqual(["2026-11-15 00:00:00.000", "2026-11-15 00:00:00.000"]);
	});

	it("applies the cutoff to the prompt list's count and page", async () => {
		await getPromptLogs(1, 2, 3, 1, 10, early, to, undefined, undefined, undefined, cutoff);
		expect(lowerBoundsSent()).toEqual(["2026-11-15 00:00:00.000", "2026-11-15 00:00:00.000"]);
	});

	it("keeps the user's own filter when retention is off", async () => {
		await getProjectLogs(1, 2, 1, 10, { fromDate: early, toDate: to, contentKeptFrom: null });
		expect(lowerBoundsSent()).toEqual(["2026-10-01 00:00:00.000", "2026-10-01 00:00:00.000"]);
	});
});
