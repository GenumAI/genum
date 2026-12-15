/**
 * One row of a log list.
 *
 * `in`, `out` and `placeholders` are deliberately NOT here: a list of ten rows used to
 * carry the full prompt and the full model answer for every row the query scanned, which
 * is what exhausted ClickHouse's query memory limit on `GET /prompts/:id/logs`. The
 * payload lives in `LogDetail`, fetched for the one row a user opens.
 */
export interface Log {
	/**
	 * Addresses this row for `LogDetail`. A `UInt64` kept as a string end to end -- as a
	 * number it would round and address nothing.
	 */
	log_id: string;
	log_lvl: string;
	timestamp: string;
	source: string;
	vendor: string;
	model: string;
	tokens_sum: number;
	cost: number;
	response_ms: number;
	description?: string;
	tokens_in?: number;
	tokens_out?: number;
	/** Parts of `tokens_in` / `tokens_out` / `cost` (see core `LogUsage`). Zero on rows written before they were recorded. */
	tokens_in_cache_read?: number;
	tokens_in_cache_write?: number;
	tokens_out_reasoning?: number;
	cost_in_cache_read?: number;
	cost_in_cache_write?: number;
	cost_out_reasoning?: number;
	log_type?: string;
	user_name?: string;
	api?: string;
	prompt_id?: number;
	/**
	 * Set on a run that recorded a trajectory. The backend has always sent it
	 * (`transformRowToLogDocument`); it is what turns "add testcase from log" into the
	 * step picker instead of a plain text testcase.
	 */
	trace_id?: string;
	/**
	 * The run is older than the log retention setting allows, so its input and output may
	 * have been deleted. Derived from the row's age, never from its content: deleted text
	 * reads back as '', exactly like a run that genuinely returned nothing. Always false on
	 * a list row: the lists only return runs whose content is still kept.
	 */
	content_expired?: boolean;
}

/** The payload half of a log row, fetched when the details dialog opens. */
export interface LogDetail {
	log_id: string;
	in: string;
	out: string;
	placeholders?: Record<string, string>;
	/** See `Log.content_expired`. */
	content_expired?: boolean;
}

/** The instance's log content retention (`LOG_CONTENT_RETENTION_DAYS`), as of the request. */
export interface LogRetention {
	/** Days of content kept now; null = kept forever. */
	days: number | null;
	/** When the current setting took effect (ISO). */
	since: string;
	/** Runs before this instant may have lost their content; null if retention was never on. */
	contentExpiredBefore: string | null;
}

export interface LogsResponse {
	logs: Log[];
	total: number;
	/** Null (or absent from an older server) when retention was never configured. */
	retention?: LogRetention | null;
}

export interface PromptName {
	id: number;
	name: string;
}
