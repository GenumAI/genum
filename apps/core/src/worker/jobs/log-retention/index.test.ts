import { beforeEach, describe, expect, it, vi } from "vitest";

// `jobs` registers every job; their imports read env and open the ClickHouse client.
vi.mock("@/env", () => ({ env: {} }));
vi.mock("@/services/logger/client", () => ({
	clickhouseClient: { query: vi.fn(), command: vi.fn() },
	clickhouseDatabase: "lr",
	CLICKHOUSE_TABLES: { LOGS: "logs", TRACE_SPANS: "trace_spans" },
}));
vi.mock("@/database/db", () => ({ db: {} }));

import { CLICKHOUSE_TABLES } from "@/services/logger/client";
import { jobs } from "../index";
import type { RetentionClickhouse } from "./clickhouse";
import { CONTENT_COLUMNS } from "./columns";
import { createLogRetentionJob, logRetention } from "./index";
import type { ColumnTtl } from "./plan";

const LOGS = CLICKHOUSE_TABLES.LOGS;
const SPANS = CLICKHOUSE_TABLES.TRACE_SPANS;
const ours = (days: number) => `timestamp + toIntervalDay(${days})`;

/** A ClickHouse whose columns are mutable, so a second run sees what the first one set. */
function fakeClickhouse(initialTtl: string) {
	const tables: Record<string, ColumnTtl[]> = {};
	for (const table of [LOGS, SPANS]) {
		tables[table] = [
			{ name: "timestamp", type: "DateTime64(3)", ttl: "" },
			...CONTENT_COLUMNS[table].map((name) => ({ name, type: "String", ttl: initialTtl })),
		];
	}
	const setAll = (ttl: string) => {
		for (const cols of Object.values(tables)) {
			for (const c of cols) if (c.name !== "timestamp") c.ttl = ttl;
		}
	};
	const ch = {
		readColumns: vi.fn<RetentionClickhouse["readColumns"]>(async (table) =>
			tables[table].map((c) => ({ ...c })),
		),
		alter: vi.fn<RetentionClickhouse["alter"]>(async () => {}),
		countBetween: vi.fn<RetentionClickhouse["countBetween"]>(async () => 1234),
	} satisfies RetentionClickhouse;
	return { ch, tables, setAll };
}

function fakeEpochs(latestDays: number | null | "none") {
	let latest = latestDays === "none" ? null : { id: 1, days: latestDays, effectiveAt: new Date() };
	return {
		latest: vi.fn(async () => latest),
		append: vi.fn(async (days: number | null) => {
			latest = { id: 2, days, effectiveAt: new Date() };
			return latest;
		}),
	};
}

function setup(opts: { desired: number | null; ttl: string; latest: number | null | "none" }) {
	let desired = opts.desired;
	const fake = fakeClickhouse(opts.ttl);
	const epochs = fakeEpochs(opts.latest);
	const log = vi.fn();
	const warn = vi.fn();
	const job = createLogRetentionJob({
		desired: () => desired,
		ch: fake.ch,
		epochs,
		db: "lr",
		log,
		warn,
	});
	const signal = new AbortController().signal;
	const run = () => job.run({ signal, slot: new Date() });
	return {
		...fake,
		epochs,
		log,
		warn,
		run,
		signal,
		setDesired: (d: number | null) => {
			desired = d;
		},
	};
}

const warnings = (warn: ReturnType<typeof vi.fn>) => warn.mock.calls.map((c) => String(c[0]));

describe("log-retention job", () => {
	beforeEach(() => vi.clearAllMocks());

	it("is registered daily with a 300 s timeout", () => {
		expect(logRetention).toMatchObject({
			name: "log-retention",
			everyMs: 3_600_000,
			slotMs: 86_400_000,
			timeoutMs: 300_000,
		});
		expect(jobs).toContain(logRetention);
	});

	it("does nothing when off and nothing is set", async () => {
		const t = setup({ desired: null, ttl: "", latest: "none" });
		await t.run();
		expect(t.ch.alter).not.toHaveBeenCalled();
		expect(t.ch.countBetween).not.toHaveBeenCalled();
		expect(t.epochs.append).not.toHaveBeenCalled();
	});

	it("turns on: alters both tables once, warns with the row count, writes the epoch", async () => {
		const t = setup({ desired: 30, ttl: "", latest: "none" });
		await t.run();
		expect(t.ch.alter).toHaveBeenCalledTimes(2);
		expect(t.ch.alter.mock.calls[0][0]).toContain("ALTER TABLE `lr`.`logs`");
		expect(t.ch.alter.mock.calls[1][0]).toContain("ALTER TABLE `lr`.`trace_spans`");
		expect(t.ch.countBetween).toHaveBeenCalledWith(LOGS, null, 30, t.signal);
		expect(warnings(t.warn).some((w) => w.includes("old=forever new=30 rows=1234"))).toBe(true);
		expect(t.epochs.append).toHaveBeenCalledTimes(1);
		expect(t.epochs.append).toHaveBeenCalledWith(30);
	});

	it("second run is a no-op", async () => {
		const t = setup({ desired: 30, ttl: "", latest: "none" });
		await t.run();
		t.setAll(ours(30));
		t.ch.alter.mockClear();
		t.epochs.append.mockClear();
		await t.run();
		expect(t.ch.alter).not.toHaveBeenCalled();
		expect(t.epochs.append).not.toHaveBeenCalled();
		expect(t.log).toHaveBeenLastCalledWith("[worker] log-retention unchanged days=30");
	});

	it("grows quietly", async () => {
		const t = setup({ desired: 90, ttl: ours(30), latest: 30 });
		await t.run();
		expect(t.ch.alter).toHaveBeenCalledTimes(2);
		expect(t.ch.countBetween).not.toHaveBeenCalled();
		expect(warnings(t.warn).some((w) => w.includes("SHRINK"))).toBe(false);
		expect(t.epochs.append).toHaveBeenCalledWith(90);
	});

	it("shrinks loudly, counting only rows between the new and the old value", async () => {
		const t = setup({ desired: 30, ttl: ours(90), latest: 90 });
		await t.run();
		expect(t.ch.countBetween).toHaveBeenCalledWith(LOGS, 90, 30, t.signal);
		expect(t.ch.countBetween).toHaveBeenCalledWith(SPANS, 90, 30, t.signal);
		expect(warnings(t.warn)).toContain(
			"[worker] log-retention SHRINK table=logs old=90 new=30 rows=1234: their content is deleted permanently",
		);
		expect(t.epochs.append).toHaveBeenCalledWith(30);
	});

	it("unset removes every TTL and records forever", async () => {
		const t = setup({ desired: null, ttl: ours(30), latest: 30 });
		await t.run();
		expect(t.ch.alter).toHaveBeenCalledTimes(2);
		expect(t.ch.alter.mock.calls[0][0]).toContain("REMOVE TTL");
		expect(warnings(t.warn).some((w) => w.includes("log-retention REMOVE table=logs"))).toBe(true);
		expect(t.epochs.append).toHaveBeenCalledWith(null);
		expect(t.log).toHaveBeenLastCalledWith("[worker] log-retention epoch days=forever");
	});

	it("warns about a TTL it did not write and overwrites it", async () => {
		const t = setup({ desired: 30, ttl: "toDateTime(timestamp) + toIntervalMonth(1)", latest: 30 });
		await t.run();
		expect(warnings(t.warn).some((w) => w.includes("foreign TTL") && w.includes("logs.in"))).toBe(
			true,
		);
		expect(t.ch.alter).toHaveBeenCalledTimes(2);
	});

	it("writes the epoch when ClickHouse already matches but the epoch does not", async () => {
		const t = setup({ desired: 30, ttl: ours(30), latest: "none" });
		await t.run();
		expect(t.ch.alter).not.toHaveBeenCalled();
		expect(t.epochs.append).toHaveBeenCalledWith(30);
	});

	it("passes the signal to every ClickHouse call", async () => {
		const t = setup({ desired: 30, ttl: "", latest: "none" });
		await t.run();
		const calls = [
			...t.ch.readColumns.mock.calls.map((c) => c[1]),
			...t.ch.alter.mock.calls.map((c) => c[1]),
			...t.ch.countBetween.mock.calls.map((c) => c[3]),
		];
		expect(calls.length).toBe(6);
		for (const s of calls) expect(s).toBe(t.signal);
	});

	it("does not write the epoch when an ALTER rejects", async () => {
		const t = setup({ desired: 30, ttl: "", latest: "none" });
		t.ch.alter.mockImplementation(async (sql: string) => {
			if (sql.includes("trace_spans")) throw new Error("aborted");
		});
		await expect(t.run()).rejects.toThrow("aborted");
		expect(t.epochs.append).not.toHaveBeenCalled();
	});
});
