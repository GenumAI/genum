/**
 * Which organizations are active: those with at least one row of any kind in `logs` within
 * the last ACTIVE_WINDOW_DAYS. Only they are told about their models; a dormant account
 * still holding a prompt on an old default model is not mailed about it.
 */

import { CLICKHOUSE_TABLES, clickhouseClient } from "@/services/logger/client";

export const ACTIVE_WINDOW_DAYS = 90;

/**
 * The timestamp bound comes first so ClickHouse prunes the monthly partitions outside the
 * window before it looks at `orgId`. The ids are a bound parameter, never spliced in.
 */
export function activeOrgsSql(table: string): string {
	return `SELECT orgId
	FROM ${table}
	WHERE timestamp >= now64(3) - INTERVAL ${ACTIVE_WINDOW_DAYS} DAY
		AND orgId IN {ids: Array(UInt32)}
	GROUP BY orgId`;
}

export async function queryActiveOrgs(ids: number[], signal: AbortSignal): Promise<Set<number>> {
	if (ids.length === 0) return new Set();
	const result = await clickhouseClient.query({
		query: activeOrgsSql(CLICKHOUSE_TABLES.LOGS),
		query_params: { ids },
		format: "JSONEachRow",
		abort_signal: signal,
	});
	const rows = (await result.json()) as { orgId: number | string }[];
	return new Set(rows.map((r) => Number(r.orgId)));
}
