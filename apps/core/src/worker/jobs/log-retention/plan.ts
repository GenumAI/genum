/**
 * Pure: what the log-retention job changes, and the DDL that changes it. The job diffs the
 * TTL ClickHouse reports against the desired days and alters only what differs, because
 * every `MODIFY COLUMN ... TTL` queues a MATERIALIZE TTL mutation over the whole table.
 */

import type { CLICKHOUSE_TABLES } from "@/services/logger/client";
import { CONTENT_COLUMNS } from "./columns";

/** One column as `DESCRIBE TABLE` reports it; `ttl` is '' when the column has none. */
export type ColumnTtl = { name: string; type: string; ttl: string };

export type TablePlan = {
	table: CLICKHOUSE_TABLES;
	/** Columns to give `TTL timestamp + INTERVAL <desired> DAY`. */
	set: string[];
	/** Columns to `REMOVE TTL` from (desired is null). */
	remove: string[];
	/** Columns whose current TTL this job did not write. They are in `set` or `remove`. */
	foreign: string[];
	/** The largest current days among the content columns; null if any has none (or a foreign one). */
	oldDays: number | null;
	/** Each content column's type, restated in MODIFY COLUMN (ClickHouse 25.10 requires it). */
	types: Record<string, string>;
};

/** ClickHouse normalizes our `timestamp + INTERVAL N DAY` to this on read-back (25.10). */
const OURS = /^timestamp \+ toIntervalDay\((\d+)\)$/;

export function parseTtlDays(expr: string): number | null | "foreign" {
	if (expr === "") return null;
	const m = OURS.exec(expr);
	return m ? Number(m[1]) : "foreign";
}

export function planTable(
	table: CLICKHOUSE_TABLES,
	columns: ColumnTtl[],
	desired: number | null,
): TablePlan {
	const byName = new Map(columns.map((c) => [c.name, c]));
	const plan: TablePlan = { table, set: [], remove: [], foreign: [], oldDays: null, types: {} };
	let anyForever = false;
	let maxDays: number | null = null;

	for (const name of CONTENT_COLUMNS[table]) {
		const col = byName.get(name);
		if (!col) throw new Error(`log-retention: column ${table}.${name} not found`);
		plan.types[name] = col.type;

		const current = parseTtlDays(col.ttl);
		if (current === "foreign") plan.foreign.push(name);
		if (typeof current === "number") {
			maxDays = maxDays === null ? current : Math.max(maxDays, current);
		} else {
			anyForever = true;
		}

		if (desired === null) {
			if (current !== null) plan.remove.push(name);
		} else if (current !== desired) {
			plan.set.push(name);
		}
	}

	plan.oldDays = anyForever ? null : maxDays;
	return plan;
}

/** Turning retention on from "forever" counts as shrinking: it deletes content too. */
export function isShrink(oldDays: number | null, desired: number | null): boolean {
	return desired !== null && (oldDays === null || desired < oldDays);
}

/** A type as DESCRIBE prints it: identifiers, digits, parentheses, commas and spaces only. */
const SAFE_TYPE = /^[A-Za-z0-9_(), ]+$/;

const quote = (identifier: string) => `\`${identifier}\``;

/**
 * One ALTER for the whole table, or null when nothing differs. DDL takes no parameters, so
 * `desired` (a validated integer) and the type (as ClickHouse itself printed it) are inlined;
 * identifiers come only from CONTENT_COLUMNS and are backtick-quoted.
 */
export function buildAlterSql(db: string, plan: TablePlan, desired: number | null): string | null {
	const clauses: string[] = [];
	if (desired !== null) {
		if (!Number.isInteger(desired))
			throw new Error(`log-retention: days ${desired} is not an integer`);
		for (const name of plan.set) {
			const type = plan.types[name];
			if (!type || !SAFE_TYPE.test(type)) {
				throw new Error(
					`log-retention: refusing column type ${JSON.stringify(type)} of ${plan.table}.${name}`,
				);
			}
			clauses.push(
				`MODIFY COLUMN ${quote(name)} ${type} TTL timestamp + INTERVAL ${desired} DAY`,
			);
		}
	}
	for (const name of plan.remove) clauses.push(`MODIFY COLUMN ${quote(name)} REMOVE TTL`);
	if (clauses.length === 0) return null;
	return `ALTER TABLE ${quote(db)}.${quote(plan.table)} ${clauses.join(", ")}`;
}
