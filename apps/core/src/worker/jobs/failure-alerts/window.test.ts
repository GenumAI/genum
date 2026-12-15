import { describe, expect, it, vi } from "vitest";

vi.mock("@/services/logger/client", () => ({
	clickhouseClient: { query: vi.fn() },
	CLICKHOUSE_TABLES: { LOGS: "logs" },
}));

import { clickhouseClient } from "@/services/logger/client";
import {
	failureWindowSql,
	modelGoneWindowSql,
	queryFailureWindow,
	queryModelGoneWindow,
	toFailureGroup,
} from "./window";

const sql = failureWindowSql("logs");

const row = (over: Record<string, unknown> = {}) => ({
	orgId: 4,
	source: "api",
	key_owner: "org",
	vendor: "OPENAI",
	error_kind: "provider_auth",
	errors: "7",
	successes: "0",
	prompt_ids: [3, 9],
	sample: "bad key",
	last_error_at: "2026-12-15 10:04:59.123",
	...over,
});

describe("failureWindowSql", () => {
	it("never selects prompt input or output", () => {
		expect(sql).not.toMatch(/`in`|`out`|\binput\b|\boutput\b/);
		expect(sql).not.toMatch(/\bin\b|\bout\b/);
		expect(sql).not.toContain("*, ");
		expect(sql).not.toMatch(/SELECT \*\s+FROM\s+\$?\{?logs/);
	});

	it("counts by level only", () => {
		expect(sql).toContain("countIf(log_lvl = 'ERROR')");
		expect(sql).toContain("countIf(log_lvl != 'ERROR')");
		// select list, testcase-duplicate exclusion, GROUP BY -- and nowhere else
		expect(sql.match(/error_kind/g)).toHaveLength(3);
		expect(sql).toMatch(/SELECT orgId, source, key_owner, vendor, error_kind,/);
		expect(sql).toMatch(/GROUP BY orgId, source, key_owner, vendor, error_kind/);
		expect(sql).not.toMatch(/If\([^)]*error_kind/);
	});

	it("drops the duplicate testcase row", () => {
		expect(sql).toContain(
			"NOT (source = 'testcase' AND log_type = 'pre' AND error_kind = 'other' AND trace_id IS NOT NULL)",
		);
	});

	it("excludes otlp and bounds the window", () => {
		expect(sql).toContain("source != 'otlp'");
		expect(sql).toContain("timestamp >= {from: DateTime64(3)}");
		expect(sql).toContain("timestamp <= {to: DateTime64(3)}");
		expect(sql).toContain("FROM logs");
	});
});

describe("toFailureGroup", () => {
	it("maps a row with quoted 64-bit counts", () => {
		const g = toFailureGroup(row());
		expect(g).toMatchObject({
			orgId: 4,
			source: "api",
			keyOwner: "org",
			vendor: "OPENAI",
			kind: "provider_auth",
			errors: 7,
			successes: 0,
			promptIds: [3, 9],
			sample: "bad key",
		});
		expect(g.lastErrorAt.toISOString()).toBe("2026-12-15T10:04:59.123Z");
	});

	it("truncates a sample to 500 characters even if the database did not", () => {
		expect(toFailureGroup(row({ sample: "ü".repeat(600) })).sample).toHaveLength(500);
	});

	it("caps prompts at 10", () => {
		const ids = Array.from({ length: 12 }, (_, i) => i + 1);
		expect(toFailureGroup(row({ prompt_ids: ids })).promptIds).toHaveLength(10);
	});
});

describe("queryFailureWindow", () => {
	it("queries the last 10 minutes with the job's signal and quoted integers", async () => {
		const query = vi.mocked(clickhouseClient.query);
		query.mockResolvedValue({ json: async () => [row()] } as never);
		const { signal } = new AbortController();
		const now = new Date("2026-12-15T10:10:00.000Z");

		const groups = await queryFailureWindow(now, signal);

		expect(groups).toHaveLength(1);
		const args = query.mock.calls[0][0];
		expect(args).toMatchObject({
			query: sql,
			format: "JSONEachRow",
			query_params: { from: "2026-12-15 10:00:00.000", to: "2026-12-15 10:10:00.000" },
			clickhouse_settings: { output_format_json_quote_64bit_integers: 1 },
		});
		expect(args.abort_signal).toBe(signal);
	});
});

describe("modelGoneWindowSql", () => {
	const goneSql = modelGoneWindowSql("logs");
	const gone = "log_lvl = 'ERROR' AND error_kind = 'provider_model_gone'";

	it("gates model-gone counts on level and kind", () => {
		// Old rows read error_kind 'other', so they never match; successes gate on level alone.
		expect(goneSql).toContain(`countIf(${gone}) AS errors`);
		expect(goneSql).toContain(`countIf(${gone} AND key_owner = 'genum') AS genum_errors`);
		expect(goneSql).toContain("countIf(log_lvl != 'ERROR') AS successes");
		expect(goneSql).toContain(`uniqIf(orgId, ${gone}) AS org_count`);
		expect(goneSql).toContain(
			`groupUniqArrayIf(10)(prompt_id, ${gone} AND prompt_id != 0) AS prompt_ids`,
		);
		expect(goneSql).toContain(`maxIf(timestamp, ${gone}) AS last_error_at`);
		expect(goneSql).toMatch(/GROUP BY vendor, model\s*\) WHERE errors > 0/);
	});

	it("never selects prompt input or output", () => {
		expect(goneSql).not.toMatch(/\bin\b|\bout\b|\binput\b|\boutput\b|description/);
		expect(goneSql).not.toMatch(/SELECT \*\s+FROM\s+logs/);
	});

	it("excludes otlp and custom keys", () => {
		expect(goneSql).toContain("source != 'otlp'");
		expect(goneSql).toContain("key_owner IN ('genum', 'org')");
		expect(goneSql).toContain("timestamp >= {from: DateTime64(3)}");
		expect(goneSql).toContain("timestamp <= {to: DateTime64(3)}");
		expect(goneSql).toContain("FROM logs");
	});
});

describe("queryModelGoneWindow", () => {
	it("maps quoted counts and passes the window and the signal", async () => {
		const query = vi.mocked(clickhouseClient.query);
		query.mockResolvedValue({
			json: async () => [
				{
					vendor: "OPENAI",
					model: "gpt-4o",
					errors: "3",
					genum_errors: "1",
					successes: "0",
					org_count: "12",
					prompt_ids: Array.from({ length: 12 }, (_, i) => String(i + 1)),
					last_error_at: "2026-12-15 10:04:59.123",
				},
			],
		} as never);
		const { signal } = new AbortController();
		const groups = await queryModelGoneWindow(new Date("2026-12-15T10:10:00.000Z"), signal);

		expect(groups).toEqual([
			{
				vendor: "OPENAI",
				model: "gpt-4o",
				errors: 3,
				genumErrors: 1,
				successes: 0,
				orgCount: 12,
				promptIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
				lastErrorAt: new Date("2026-12-15T10:04:59.123Z"),
			},
		]);
		const args = query.mock.calls.at(-1)?.[0];
		expect(args).toMatchObject({
			query: modelGoneWindowSql("logs"),
			format: "JSONEachRow",
			query_params: { from: "2026-12-15 10:00:00.000", to: "2026-12-15 10:10:00.000" },
			clickhouse_settings: { output_format_json_quote_64bit_integers: 1 },
		});
		expect(args?.abort_signal).toBe(signal);
	});
});
