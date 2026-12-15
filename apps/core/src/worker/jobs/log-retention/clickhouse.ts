/**
 * The log-retention job's only contact with ClickHouse. Every call carries the job's
 * `signal`, so the runner's timeout cancels the request in flight.
 *
 * Checked on clickhouse/clickhouse-server:25.10 (25.10.7.6) against our migrations, with
 * 200 000 `logs` and 50 000 `trace_spans` rows spread over 400 days:
 *
 * - `MODIFY COLUMN `in` TTL timestamp + INTERVAL 30 DAY` is a SYNTAX_ERROR: without a type
 *   the parser reads `TTL` as the type name. The type must be restated
 *   (`MODIFY COLUMN `in` String TTL ...`), so it is taken verbatim from DESCRIBE. Restating
 *   the column's own type queues no type-conversion mutation and keeps its DEFAULT and COMMENT.
 *   The job still refuses a content column with a DEFAULT or CODEC (see columns.ts) rather
 *   than depend on how each version treats what the statement does not restate.
 * - A TTL on `timestamp DateTime64(3)` is accepted as is; no toDateTime() is needed.
 * - Expired String reads `''`, Nullable(String) `NULL`, Map(LowCardinality(String), String)
 *   `{}`. The MATERIALIZE TTL mutation wipes them without an OPTIMIZE ... FINAL.
 * - The TTL reads back from `DESCRIBE TABLE` (column `ttl_expression`) normalized to
 *   `timestamp + toIntervalDay(30)`. `system.columns` has no TTL field at all.
 * - `materialize_ttl_after_modify` is 1: each ALTER statement queues ONE `MATERIALIZE TTL`
 *   mutation however many columns it carries. A change (30 -> 90) and a shrink (90 -> 10)
 *   are one mutation each; metrics (`count()`, `sum(tokens_in)`) are untouched.
 * - `MODIFY COLUMN ... REMOVE TTL` (several per statement are fine) clears `ttl_expression`
 *   to `''`, queues no mutation and restores nothing: wiped rows stay `''`.
 * - Re-sending an identical TTL queued no mutation on 25.10.7, but the job does not rely on
 *   that: it sends no ALTER when nothing differs.
 */

import {
	type CLICKHOUSE_TABLES,
	clickhouseClient,
	clickhouseDatabase,
} from "@/services/logger/client";
import { QUOTE_64BIT_INTEGERS } from "@/services/logger/queries";
import type { ColumnTtl } from "./plan";

export type RetentionClickhouse = {
	readColumns(table: CLICKHOUSE_TABLES, signal: AbortSignal): Promise<ColumnTtl[]>;
	alter(sql: string, signal: AbortSignal): Promise<void>;
	/** Rows older than `olderThanDays` and, when set, not older than `newerThanDays`. */
	countBetween(
		table: CLICKHOUSE_TABLES,
		newerThanDays: number | null,
		olderThanDays: number,
		signal: AbortSignal,
	): Promise<number>;
};

/** Identifiers only from our own constants: the env database name and the table enum. */
const qualified = (table: CLICKHOUSE_TABLES) => `\`${clickhouseDatabase}\`.\`${table}\``;

export const clickhouseRetention: RetentionClickhouse = {
	async readColumns(table, signal) {
		const result = await clickhouseClient.query({
			query: `DESCRIBE TABLE ${qualified(table)}`,
			format: "JSONEachRow",
			abort_signal: signal,
		});
		const rows = (await result.json()) as {
			name: string;
			type: string;
			ttl_expression?: string;
			default_type?: string;
			default_expression?: string;
			codec_expression?: string;
		}[];
		return rows.map((r) => ({
			name: r.name,
			type: r.type,
			ttl: r.ttl_expression ?? "",
			defaultType: r.default_type ?? "",
			defaultExpression: r.default_expression ?? "",
			codec: r.codec_expression ?? "",
		}));
	},

	async alter(sql, signal) {
		await clickhouseClient.command({ query: sql, abort_signal: signal });
	},

	async countBetween(table, newerThanDays, olderThanDays, signal) {
		const newer =
			newerThanDays === null
				? ""
				: " AND timestamp >= now() - toIntervalDay({newer: UInt32})";
		const result = await clickhouseClient.query({
			query: `SELECT count() AS n FROM ${qualified(table)}
	WHERE timestamp < now() - toIntervalDay({older: UInt32})${newer}`,
			query_params: {
				older: olderThanDays,
				...(newerThanDays === null ? {} : { newer: newerThanDays }),
			},
			format: "JSONEachRow",
			clickhouse_settings: QUOTE_64BIT_INTEGERS,
			abort_signal: signal,
		});
		const rows = (await result.json()) as { n: string | number }[];
		return Number(rows[0]?.n ?? 0);
	},
};
