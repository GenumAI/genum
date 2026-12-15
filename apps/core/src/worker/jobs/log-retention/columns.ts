/**
 * The columns LOG_CONTENT_RETENTION_DAYS expires: what a customer sent and got back. Every
 * other column is kept forever, metrics above all (`tokens_*`, `cost*`, `response_ms`,
 * `duration_ms`, `model`, `vendor`, ids, `timestamp`, `error_kind`, `key_owner`, `log_id`).
 *
 * `trace_spans.name`, `trace_spans.placeholders`, `tools_offered` and `prompt_version` are
 * kept on purpose: they hold tool, variant and version names, not content, and replay needs
 * them. `logs.placeholders` holds the values a run was given, so it goes.
 *
 * Both tables have `timestamp DateTime64(3)`, the column every TTL is computed from.
 */

import { CLICKHOUSE_TABLES } from "@/services/logger/client";

export const CONTENT_COLUMNS: Record<CLICKHOUSE_TABLES, readonly string[]> = {
	[CLICKHOUSE_TABLES.LOGS]: ["in", "out", "description", "memory_key", "placeholders"],
	[CLICKHOUSE_TABLES.TRACE_SPANS]: ["input", "output", "tool_args", "tool_result", "tool_error"],
};
