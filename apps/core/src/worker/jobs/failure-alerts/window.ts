/**
 * The failure window: one ClickHouse read of the last 10 minutes of `logs`, grouped by
 * whatever can route a failure (organization, source, key owner, vendor, error kind).
 * Stateless: every run reads the whole window again, with no cursor to lose or replay.
 */

import { CLICKHOUSE_TABLES, clickhouseClient } from "@/services/logger/client";
import { formatClickHouseTimestamp, parseClickHouseTimestamp } from "@/services/logger/mappers";
import { QUOTE_64BIT_INTEGERS } from "@/services/logger/queries";
import { ErrorKind, KeyOwner } from "@/services/logger/types";

import { PROMPTS_MAX, SAMPLE_MAX_CHARS, WINDOW_MS } from "./limits";

export { PROMPTS_MAX, SAMPLE_MAX_CHARS, WINDOW_MS };

export type FailureGroup = {
	orgId: number;
	source: string;
	keyOwner: string;
	vendor: string;
	kind: string;
	errors: number;
	successes: number;
	promptIds: number[];
	sample: string;
	lastErrorAt: Date;
};

/**
 * Every count is gated on `log_lvl`, never on `error_kind`: rows from before the column
 * existed, and rows from a replica that predates it, read `error_kind = 'other'` even when
 * they succeeded. The window function hands each error group the success count of its
 * whole (orgId, source, key_owner, vendor) partition, so a success row that lies about its
 * kind adds to `successes` and never to `errors`.
 *
 * The prompt payload columns are never selected: an alert carries ids and one truncated
 * error description, not what a customer sent or got back.
 */
export function failureWindowSql(table: string): string {
	return `SELECT * FROM (
	SELECT orgId, source, key_owner, vendor, error_kind,
		countIf(log_lvl = 'ERROR') AS errors,
		sum(countIf(log_lvl != 'ERROR')) OVER (PARTITION BY orgId, source, key_owner, vendor) AS successes,
		groupUniqArrayIf(${PROMPTS_MAX})(prompt_id, log_lvl = 'ERROR' AND prompt_id != 0) AS prompt_ids,
		substringUTF8(anyIf(ifNull(description, ''), log_lvl = 'ERROR'), 1, ${SAMPLE_MAX_CHARS}) AS sample,
		maxIf(timestamp, log_lvl = 'ERROR') AS last_error_at
	FROM ${table}
	WHERE timestamp >= {from: DateTime64(3)} AND timestamp <= {to: DateTime64(3)}
		AND source != 'otlp'
		-- a failed testcase trajectory writes a second ERROR row (log_type 'pre', kind 'other') beside the real one
		AND NOT (source = 'testcase' AND log_type = 'pre' AND error_kind = 'other' AND trace_id IS NOT NULL)
	GROUP BY orgId, source, key_owner, vendor, error_kind
) WHERE errors > 0`;
}

/** Counts arrive quoted (UInt64 under QUOTE_64BIT_INTEGERS); the caps hold even if SQL's did not. */
export function toFailureGroup(row: Record<string, unknown>): FailureGroup {
	const ids = Array.isArray(row.prompt_ids) ? row.prompt_ids.map(Number) : [];
	return {
		orgId: Number(row.orgId),
		source: String(row.source ?? ""),
		keyOwner: String(row.key_owner ?? ""),
		vendor: String(row.vendor ?? ""),
		kind: String(row.error_kind ?? ""),
		errors: Number(row.errors ?? 0),
		successes: Number(row.successes ?? 0),
		promptIds: ids.slice(0, PROMPTS_MAX),
		sample: Array.from(String(row.sample ?? ""))
			.slice(0, SAMPLE_MAX_CHARS)
			.join(""),
		lastErrorAt: parseClickHouseTimestamp(String(row.last_error_at ?? "")),
	};
}

export async function queryFailureWindow(now: Date, signal: AbortSignal): Promise<FailureGroup[]> {
	const result = await clickhouseClient.query({
		query: failureWindowSql(CLICKHOUSE_TABLES.LOGS),
		query_params: {
			from: formatClickHouseTimestamp(new Date(now.getTime() - WINDOW_MS)),
			to: formatClickHouseTimestamp(now),
		},
		format: "JSONEachRow",
		clickhouse_settings: QUOTE_64BIT_INTEGERS,
		abort_signal: signal,
	});
	const rows = (await result.json()) as Record<string, unknown>[];
	return rows.map(toFailureGroup);
}

/** One registry-or-not model's `provider_model_gone` failures, over Genum and org keys. */
export type ModelGoneGroup = {
	vendor: string;
	model: string;
	errors: number;
	/** Of `errors`, those on Genum's own key. */
	genumErrors: number;
	successes: number;
	/** Distinct organizations with an error, uncapped. */
	orgCount: number;
	promptIds: number[];
	lastErrorAt: Date;
};

/**
 * Per model, not per organization: a vendor that removes a model early breaks it for every
 * key at once, and only the operator can ship `.retired(...)`. Organizations' own keys count
 * too, because a model the registry still lists is Genum's to fix whoever's key found out.
 *
 * Errors gate on `log_lvl` AND on the kind; old rows read `other`, so they never match.
 * Successes gate on level alone. Custom keys are excluded: their models are not the registry's.
 * `genum_errors` and `org_count` let routing tell a removed model from one organization's
 * key that lacks access to it (OpenAI answers that with the same 404 `model_not_found`).
 */
export function modelGoneWindowSql(table: string): string {
	const gone = `log_lvl = 'ERROR' AND error_kind = '${ErrorKind.providerModelGone}'`;
	return `SELECT * FROM (
	SELECT vendor, model,
		countIf(${gone}) AS errors,
		countIf(${gone} AND key_owner = '${KeyOwner.genum}') AS genum_errors,
		countIf(log_lvl != 'ERROR') AS successes,
		uniqIf(orgId, ${gone}) AS org_count,
		groupUniqArrayIf(${PROMPTS_MAX})(prompt_id, ${gone} AND prompt_id != 0) AS prompt_ids,
		maxIf(timestamp, ${gone}) AS last_error_at
	FROM ${table}
	WHERE timestamp >= {from: DateTime64(3)} AND timestamp <= {to: DateTime64(3)}
		AND source != 'otlp' AND key_owner IN ('${KeyOwner.genum}', '${KeyOwner.org}')
	GROUP BY vendor, model
) WHERE errors > 0`;
}

export function toModelGoneGroup(row: Record<string, unknown>): ModelGoneGroup {
	const ids = (v: unknown) => (Array.isArray(v) ? v.map(Number).slice(0, PROMPTS_MAX) : []);
	return {
		vendor: String(row.vendor ?? ""),
		model: String(row.model ?? ""),
		errors: Number(row.errors ?? 0),
		genumErrors: Number(row.genum_errors ?? 0),
		successes: Number(row.successes ?? 0),
		orgCount: Number(row.org_count ?? 0),
		promptIds: ids(row.prompt_ids),
		lastErrorAt: parseClickHouseTimestamp(String(row.last_error_at ?? "")),
	};
}

export async function queryModelGoneWindow(
	now: Date,
	signal: AbortSignal,
): Promise<ModelGoneGroup[]> {
	const result = await clickhouseClient.query({
		query: modelGoneWindowSql(CLICKHOUSE_TABLES.LOGS),
		query_params: {
			from: formatClickHouseTimestamp(new Date(now.getTime() - WINDOW_MS)),
			to: formatClickHouseTimestamp(now),
		},
		format: "JSONEachRow",
		clickhouse_settings: QUOTE_64BIT_INTEGERS,
		abort_signal: signal,
	});
	const rows = (await result.json()) as Record<string, unknown>[];
	return rows.map(toModelGoneGroup);
}
