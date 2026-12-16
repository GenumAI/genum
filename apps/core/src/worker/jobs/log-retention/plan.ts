/**
 * Pure: what the log-retention job changes, and the DDL that changes it. The job diffs the
 * TTL ClickHouse reports against the desired days and alters only what differs, because
 * every `MODIFY COLUMN ... TTL` queues a MATERIALIZE TTL mutation over the whole table.
 */

import type { CLICKHOUSE_TABLES } from "@/services/logger/client";
import { CONTENT_COLUMNS } from "./columns";

/**
 * One column as `DESCRIBE TABLE` reports it; `ttl` is '' when the column has none. The
 * DEFAULT and CODEC fields are '' (or absent) when the column has none.
 */
export type ColumnTtl = {
	name: string;
	type: string;
	ttl: string;
	defaultType?: string;
	defaultExpression?: string;
	codec?: string;
};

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
	/**
	 * Each content column's DEFAULT / CODEC as DESCRIBE printed them, '' when it has none.
	 * MODIFY COLUMN restates only the type, so buildAlterSql refuses (fails closed on) either.
	 */
	extras: Record<string, string>;
};

/**
 * How ClickHouse reads back the TTL this job writes. `toDateTime(timestamp) + INTERVAL N DAY`
 * reads back as the first form. The second is what 1.14.0 wrote (bare `timestamp`, a
 * DateTime64(3)): 25.10 accepts it, older servers refuse it with BAD_TTL_EXPRESSION. Both are
 * ours, so an instance that took the old form is not rewritten.
 */
const OURS = /^(?:toDateTime\(timestamp\)|timestamp) \+ toIntervalDay\((\d+)\)$/;

export function parseTtlDays(expr: string): number | null | "foreign" {
	if (expr === "") return null;
	const m = OURS.exec(expr);
	return m ? Number(m[1]) : "foreign";
}

/** What MODIFY COLUMN would have to restate beyond the type: '' when nothing. */
function columnExtras(col: ColumnTtl): string {
	const parts: string[] = [];
	if (col.defaultType || col.defaultExpression) {
		parts.push(`${col.defaultType ?? ""} ${col.defaultExpression ?? ""}`.trim());
	}
	if (col.codec) parts.push(`CODEC ${col.codec}`);
	return parts.join(", ");
}

/**
 * Throws unless every column the plan set now reads back as `desired` days. Run on the
 * columns re-read after the ALTER: a read-back form parseTtlDays does not recognize would
 * otherwise look different every day and queue a whole-table mutation daily.
 */
export function verifyApplied(plan: TablePlan, after: ColumnTtl[], desired: number | null): void {
	const byName = new Map(after.map((c) => [c.name, c]));
	for (const name of plan.set) {
		const ttl = byName.get(name)?.ttl ?? "";
		if (parseTtlDays(ttl) !== desired) {
			throw new Error(
				`log-retention: ${plan.table}.${name} reads back TTL ${JSON.stringify(ttl)} after the ALTER, expected days=${desired}`,
			);
		}
	}
}

export function planTable(
	table: CLICKHOUSE_TABLES,
	columns: ColumnTtl[],
	desired: number | null,
): TablePlan {
	const byName = new Map(columns.map((c) => [c.name, c]));
	const plan: TablePlan = {
		table,
		set: [],
		remove: [],
		foreign: [],
		oldDays: null,
		types: {},
		extras: {},
	};
	let anyForever = false;
	let maxDays: number | null = null;

	for (const name of CONTENT_COLUMNS[table]) {
		const col = byName.get(name);
		if (!col) throw new Error(`log-retention: column ${table}.${name} not found`);
		plan.types[name] = col.type;
		plan.extras[name] = columnExtras(col);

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
			if (plan.extras[name]) {
				throw new Error(
					`log-retention: refusing ${plan.table}.${name}: it has ${plan.extras[name]}, which MODIFY COLUMN does not restate`,
				);
			}
			clauses.push(
				`MODIFY COLUMN ${quote(name)} ${type} TTL toDateTime(timestamp) + INTERVAL ${desired} DAY`,
			);
		}
	}
	for (const name of plan.remove) clauses.push(`MODIFY COLUMN ${quote(name)} REMOVE TTL`);
	if (clauses.length === 0) return null;
	return `ALTER TABLE ${quote(db)}.${quote(plan.table)} ${clauses.join(", ")}`;
}
