/**
 * log-retention: once a UTC day, make the content columns' TTLs in ClickHouse match
 * LOG_CONTENT_RETENTION_DAYS, then record the value in `LogRetentionEpoch`.
 *
 * The TTL is applied here and nowhere else (not at startup, not in a ClickHouse migration).
 * It reads every content column's current TTL and alters only what differs, because each
 * ALTER queues a MATERIALIZE TTL over the whole table: the second and every later run on an
 * unchanged value must send nothing. The epoch is written after both tables' ALTERs, so a
 * run that fails or is aborted writes none, and tomorrow's run repeats only what is left.
 *
 * Unset removes TTLs only if this job ever set one (an epoch with days recorded). Before
 * that, any TTL on a content column is an operator's own, and an upgrade with retention
 * never enabled must not strip it: the run warns and changes nothing.
 */

import { db } from "@/database/db";
import type { LogRetentionRepository } from "@/database/repositories/LogRetentionRepository";
import { env } from "@/env";
import { CLICKHOUSE_TABLES, clickhouseDatabase } from "@/services/logger/client";
import type { Job } from "../../types";
import { clickhouseRetention, type RetentionClickhouse } from "./clickhouse";
import { buildAlterSql, isShrink, planTable, verifyApplied } from "./plan";

export const LOG_RETENTION = "log-retention";

export type LogRetentionDeps = {
	/** Days of content to keep, or null for forever. */
	desired: () => number | null;
	ch: RetentionClickhouse;
	epochs: Pick<LogRetentionRepository, "latest" | "append" | "list">;
	/** The ClickHouse database the ALTERs qualify their table with. */
	db: string;
	log?: (line: string) => void;
	warn?: (line: string) => void;
};

const TABLES = [CLICKHOUSE_TABLES.LOGS, CLICKHOUSE_TABLES.TRACE_SPANS] as const;

const show = (days: number | null) => (days === null ? "forever" : String(days));

export function createLogRetentionJob(deps: LogRetentionDeps): Job {
	const log = deps.log ?? ((line: string) => console.log(line));
	const warn = deps.warn ?? ((line: string) => console.warn(line));

	return {
		name: LOG_RETENTION,
		everyMs: 3_600_000,
		slotMs: 86_400_000,
		timeoutMs: 300_000,
		async run({ signal }) {
			const desired = deps.desired();
			// Only a job that once set a TTL may remove one.
			const mayRemove =
				desired !== null || (await deps.epochs.list()).some((e) => e.days !== null);
			const untouched: string[] = [];

			for (const table of TABLES) {
				const plan = planTable(table, await deps.ch.readColumns(table, signal), desired);
				if (!mayRemove) {
					untouched.push(...plan.remove.map((name) => `${table}.${name}`));
					continue;
				}

				for (const name of plan.foreign) {
					warn(
						`[worker] log-retention foreign TTL on ${table}.${name}: replaced with days=${show(desired)}`,
					);
				}
				if (desired !== null && plan.set.length > 0 && isShrink(plan.oldDays, desired)) {
					const rows = await deps.ch.countBetween(table, plan.oldDays, desired, signal);
					// From forever some columns may already expire sooner: the count is an upper bound.
					const count = plan.oldDays === null ? `up to ${rows}` : String(rows);
					warn(
						`[worker] log-retention SHRINK table=${table} old=${show(plan.oldDays)} new=${desired} rows=${count}: their content is deleted permanently`,
					);
				}
				if (plan.remove.length > 0) {
					warn(
						`[worker] log-retention REMOVE table=${table} columns=${plan.remove.join(",")}: content already expired is not restored`,
					);
				}

				const sql = buildAlterSql(deps.db, plan, desired);
				if (sql !== null) {
					await deps.ch.alter(sql, signal);
					verifyApplied(plan, await deps.ch.readColumns(table, signal), desired);
				}
			}

			if (untouched.length > 0) {
				warn(
					`[worker] log-retention foreign TTL on ${untouched.join(",")}: left as is, LOG_CONTENT_RETENTION_DAYS is unset and this job never set a TTL`,
				);
			}

			const recorded = (await deps.epochs.latest())?.days ?? null;
			if (recorded !== desired) {
				await deps.epochs.append(desired);
				log(`[worker] log-retention epoch days=${show(desired)}`);
			} else {
				log(`[worker] log-retention unchanged days=${show(desired)}`);
			}
		},
	};
}

export const logRetention: Job = createLogRetentionJob({
	desired: () => env.LOG_CONTENT_RETENTION_DAYS ?? null,
	ch: clickhouseRetention,
	epochs: {
		latest: () => db.logRetention.latest(),
		list: () => db.logRetention.list(),
		append: (days) => db.logRetention.append(days),
	},
	// Read at run time: importing the job registry must not touch the ClickHouse config.
	get db() {
		return clickhouseDatabase;
	},
});
