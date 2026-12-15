import { describe, expect, it, vi } from "vitest";

vi.mock("@/services/logger/client", () => ({
	CLICKHOUSE_TABLES: { LOGS: "logs", TRACE_SPANS: "trace_spans" },
}));

import { CLICKHOUSE_TABLES } from "@/services/logger/client";
import { CONTENT_COLUMNS } from "./columns";
import { buildAlterSql, type ColumnTtl, isShrink, parseTtlDays, planTable } from "./plan";

const LOGS = CLICKHOUSE_TABLES.LOGS;
const ours = (days: number) => `timestamp + toIntervalDay(${days})`;

const TYPES: Record<string, string> = {
	in: "String",
	out: "String",
	description: "Nullable(String)",
	memory_key: "Nullable(String)",
	placeholders: "Map(LowCardinality(String), String)",
};

/** The logs table as DESCRIBE returns it: content columns with `ttl`, plus some metrics. */
function logsColumns(ttl: (name: string) => string): ColumnTtl[] {
	return [
		{ name: "timestamp", type: "DateTime64(3)", ttl: "" },
		{ name: "tokens_in", type: "UInt32", ttl: "" },
		...Object.entries(TYPES).map(([name, type]) => ({ name, type, ttl: ttl(name) })),
	];
}

describe("CONTENT_COLUMNS", () => {
	it("lists exactly the content columns", () => {
		expect(CONTENT_COLUMNS).toEqual({
			logs: ["in", "out", "description", "memory_key", "placeholders"],
			trace_spans: ["input", "output", "tool_args", "tool_result", "tool_error"],
		});
		const all = Object.values(CONTENT_COLUMNS).flat();
		for (const kept of ["tokens_in", "cost", "timestamp", "model", "name", "tools_offered"]) {
			expect(all).not.toContain(kept);
		}
	});
});

describe("parseTtlDays", () => {
	it("reads none, ours and foreign", () => {
		expect(parseTtlDays("")).toBeNull();
		expect(parseTtlDays("timestamp + toIntervalDay(30)")).toBe(30);
		expect(parseTtlDays("toDateTime(timestamp) + toIntervalMonth(1)")).toBe("foreign");
	});
});

describe("planTable", () => {
	it("plans nothing when every column already matches", () => {
		const plan = planTable(LOGS, logsColumns(() => ours(30)), 30);
		expect(plan.set).toEqual([]);
		expect(plan.remove).toEqual([]);
		expect(buildAlterSql("lr", plan, 30)).toBeNull();
	});

	it("alters only the differing column", () => {
		const plan = planTable(LOGS, logsColumns((n) => (n === "out" ? "" : ours(30))), 30);
		expect(plan.set).toEqual(["out"]);
		expect(plan.remove).toEqual([]);
		expect(plan.oldDays).toBeNull();
	});

	it("removes every TTL when unset", () => {
		const plan = planTable(LOGS, logsColumns((n) => (n === "in" ? "" : ours(30))), null);
		expect(plan.set).toEqual([]);
		expect(plan.remove).toEqual(["out", "description", "memory_key", "placeholders"]);
	});

	it("overwrites a foreign TTL", () => {
		const foreign = "toDateTime(timestamp) + toIntervalMonth(1)";
		const plan = planTable(LOGS, logsColumns((n) => (n === "in" ? foreign : ours(30))), 30);
		expect(plan.set).toContain("in");
		expect(plan.foreign).toContain("in");
	});

	it("reports the largest current days as oldDays", () => {
		const plan = planTable(LOGS, logsColumns((n) => (n === "in" ? ours(90) : ours(30))), 30);
		expect(plan.oldDays).toBe(90);
	});

	it("throws on a missing column", () => {
		const cols = logsColumns(() => "").filter((c) => c.name !== "memory_key");
		expect(() => planTable(LOGS, cols, 30)).toThrow(
			"log-retention: column logs.memory_key not found",
		);
	});
});

describe("isShrink", () => {
	it("is a shrink when turning on or lowering", () => {
		expect(isShrink(null, 30)).toBe(true);
		expect(isShrink(90, 30)).toBe(true);
		expect(isShrink(30, 90)).toBe(false);
		expect(isShrink(30, null)).toBe(false);
		expect(isShrink(30, 30)).toBe(false);
	});
});

describe("buildAlterSql", () => {
	it("builds one statement per table, restating each column's type", () => {
		const plan = planTable(LOGS, logsColumns((n) => (n === "in" || n === "out" ? "" : ours(30))), 30);
		expect(plan.set).toEqual(["in", "out"]);
		expect(buildAlterSql("lr", plan, 30)).toBe(
			"ALTER TABLE `lr`.`logs` MODIFY COLUMN `in` String TTL timestamp + INTERVAL 30 DAY, MODIFY COLUMN `out` String TTL timestamp + INTERVAL 30 DAY",
		);
	});

	it("restates Nullable and Map types verbatim", () => {
		const plan = planTable(LOGS, logsColumns((n) => (n === "placeholders" || n === "description" ? "" : ours(7))), 7);
		expect(buildAlterSql("lr", plan, 7)).toBe(
			"ALTER TABLE `lr`.`logs` MODIFY COLUMN `description` Nullable(String) TTL timestamp + INTERVAL 7 DAY, MODIFY COLUMN `placeholders` Map(LowCardinality(String), String) TTL timestamp + INTERVAL 7 DAY",
		);
	});

	it("builds a remove", () => {
		const plan = planTable(LOGS, logsColumns((n) => (n === "in" ? ours(30) : "")), null);
		expect(buildAlterSql("lr", plan, null)).toBe("ALTER TABLE `lr`.`logs` MODIFY COLUMN `in` REMOVE TTL");
	});

	it("refuses a type it would not inline safely", () => {
		const cols = logsColumns(() => "").map((c) => (c.name === "in" ? { ...c, type: "String; DROP" } : c));
		expect(() => buildAlterSql("lr", planTable(LOGS, cols, 30), 30)).toThrow(/type/);
	});
});
