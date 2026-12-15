/**
 * Types for Logger Service
 */

export enum SourceType {
	ui = "ui",
	testcase = "testcase",
	api = "api",
	/** A trace a customer sent us over OTLP; we did not run it and did not bill it. */
	otlp = "otlp",
}

export enum LogLevel {
	success = "SUCCESS",
	info = "INFO",
	warn = "WARN",
	error = "ERROR",
}

export enum LogType {
	PromptRunSuccess = "prs",
	/**
	 * A continuation turn of a playground trajectory: turns 2..N of one authoring
	 * session, sharing the `trace_id` that turn 1 (logged as `PromptRunSuccess`) minted.
	 *
	 * The split exists because the playground's agentic loop runs in the BROWSER -- the
	 * author types each tool result in -- so the server sees N independent requests and
	 * can never know which turn is the last. Every turn therefore writes its own row as
	 * it happens (usage is never held back and so never lost when a trajectory is
	 * abandoned), and this type keeps run COUNTs honest: one trajectory is one `prs`.
	 *
	 * COST IS CONSEQUENTLY SPLIT ACROSS TWO ROW TYPES. The full cost of a trajectory is
	 * `sum(cost) WHERE log_type IN ('prs', 'prt') AND trace_id = ...`, never the `prs`
	 * row alone.
	 */
	PromptRunTurn = "prt",
	/**
	 * One turn of a session a customer sent us over OTLP, rather than one we ran.
	 *
	 * It exists so an ingested session is REACHABLE: the logs list is the only entry point
	 * to a trajectory, so a session with no row here is stored correctly and can never be
	 * opened -- and `trace_spans` is append-only, so a row not written now cannot be
	 * written later for traces already ingested.
	 *
	 * Its usage columns are deliberately ZERO. The sender's token counts live on the spans,
	 * where they are displayed per step; summed into this table they would mix a
	 * customer's own traffic into our billing totals, which the ingest design forbids.
	 * Writing zeros is what makes every `sum(cost)` and `sum(tokens_*)` in `queries.ts`
	 * correct without touching one of them -- and there are a dozen, each a chance to get
	 * an exclusion subtly wrong.
	 *
	 * Excluded from run COUNTS alongside `prt` (see `RUN_COUNT`): an ingested session is
	 * not a run of ours, and counting it would deflate every per-run average.
	 */
	TraceIngested = "oti",
	PromptRunError = "pre",
	AIError = "ae",
	TechnicalError = "te",
}

/**
 * What kind of failure an ERROR row records, so a failure can be routed to whoever can fix
 * it. A closed set: add a value here and to the migration comment, never free text.
 * Rows written before the column existed read `other`; rows that are not errors write `''`.
 */
export enum ErrorKind {
	modelRetired = "model_retired",
	modelDisabled = "model_disabled",
	noProviderKey = "no_provider_key",
	providerBilling = "provider_billing",
	providerAuth = "provider_auth",
	providerModelGone = "provider_model_gone",
	rateLimited = "rate_limited",
	providerError = "provider_error",
	other = "other",
}

/**
 * Whose key paid for a run (or was missing for it). Taken from the key's origin, never
 * from whether quota was charged. Empty means "not recorded".
 */
export enum KeyOwner {
	genum = "genum",
	org = "org",
	custom = "custom",
}

/**
 * The usage half of a log row: every field a trajectory's root row must SUM across its turns
 * rather than copy from the last one. `ZERO_USAGE` in `usage.ts` is the one place these fields
 * are listed.
 */
export interface LogUsage {
	tokens_in: number;
	tokens_out: number;
	tokens_sum: number;
	cost: number;
	/** Summed too, deliberately -- see `logTrajectoryRun`. */
	response_ms: number;
	/** Input tokens the vendor served from its cache. A subset of `tokens_in`. */
	tokens_in_cache_read: number;
	/** Input tokens the vendor wrote to its cache. A subset of `tokens_in`. */
	tokens_in_cache_write: number;
	/** Output tokens spent on reasoning. A subset of `tokens_out`; 0 when the vendor does not report it. */
	tokens_out_reasoning: number;
	/** What `tokens_in_cache_read` cost. A part of `cost`. */
	cost_in_cache_read: number;
	/** What `tokens_in_cache_write` cost. A part of `cost`. */
	cost_in_cache_write: number;
	/** What `tokens_out_reasoning` cost, at the output price. A part of `cost`. */
	cost_out_reasoning: number;
}

export interface LogDocument extends LogUsage {
	// metadata
	timestamp?: Date;
	source: SourceType;

	// response
	log_lvl: LogLevel;
	log_type: LogType;
	description?: string;
	/** Set on ERROR rows; `logUsage` writes `other` when an ERROR row names none. */
	error_kind?: ErrorKind;
	/** Whose key the run used; unset when no key was resolved. */
	key_owner?: KeyOwner;

	// project info
	orgId: number;
	project_id: number;
	prompt_id: number;
	user_id?: number;
	api_key_id?: number;
	testcase_id?: number;

	// agentic run: set when this row is the root span of a trajectory
	trace_id?: string;

	// AI info
	vendor: string;
	model: string;

	// payload
	in: string;
	out: string;
	memory_key?: string;
	placeholders?: Record<string, string>;
}

/**
 * One row of a log LIST -- deliberately `LogDocument` minus its payload.
 *
 * `in`, `out` and `placeholders` are absent because a list must never read them: they are
 * unbounded (a model answer is routinely megabytes) and a page of 10 used to drag them
 * through a scan of every matching row. They come from `getLogDetail` instead, addressed
 * by `log_id`.
 */
export type LogListEntry = Omit<LogDocument, "in" | "out" | "memory_key" | "placeholders"> & {
	/**
	 * `UInt64` as a string: JSON cannot hold it exactly, and nothing here does arithmetic
	 * on it -- it is an address that goes back out to ClickHouse unchanged.
	 */
	log_id: string;
};

/** The payload half, fetched for one row when the details dialog opens. */
export interface LogDetail {
	log_id: string;
	in: string;
	out: string;
	placeholders?: Record<string, string>;
}

export interface LogSearchResult {
	logs: LogListEntry[];
	total: number;
	page: number;
	pageSize: number;
}

export interface ProjectUsageStats {
	project_id: number;
	orgId: number;
	total_requests: number;
	total_tokens_in: number;
	total_tokens_out: number;
	total_tokens_sum: number;
	average_response_ms: number;
	total_cost: number;
	from_date: string;
	to_date: string;
}

export interface PromptUsageStats {
	prompt_id: number;
	total_requests: number;
	total_tokens_in: number;
	total_tokens_out: number;
	total_tokens_sum: number;
	average_response_ms: number;
	total_cost: number;
	success_rate: number;
	error_rate: number;
	last_used: string | null;
	first_used: string | null;
}

export interface ModelUsageStats {
	model: string;
	vendor: string;
	total_requests: number;
	total_tokens_in: number;
	total_tokens_out: number;
	total_tokens_sum: number;
	total_cost: number;
	average_response_ms: number;
}

export interface UserActivityStats {
	user_id: number;
	user_name?: string | null;
	total_requests: number;
	total_tokens_sum: number;
	total_cost: number;
	last_activity: string | null;
	first_activity: string | null;
}

export interface ApiKeyUsageStats {
	api_key_id: number;
	api_key_name?: string | null;
	total_requests: number;
	total_tokens_sum: number;
	total_cost: number;
	last_activity: string | null;
}

export interface ProjectDetailedUsageStats {
	project_id: number;
	orgId: number;
	from_date: string;
	to_date: string;
	total_requests: number;
	total_tokens_in: number;
	total_tokens_out: number;
	total_tokens_sum: number;
	average_response_ms: number;
	total_cost: number;
	prompts: PromptUsageStats[];
	models: ModelUsageStats[];
	users: UserActivityStats[];
	api_keys: ApiKeyUsageStats[];
}

export interface ProjectDailyUsageStats {
	date: string;
	total_requests: number;
	total_tokens_sum: number;
	total_cost: number;
}

export interface ProjectDetailedUsageStatsV2 extends ProjectDetailedUsageStats {
	daily_stats: ProjectDailyUsageStats[];
}

export interface ProjectLogsFilter {
	logLevel?: LogLevel;
	promptId?: number;
	fromDate?: Date;
	toDate?: Date;
	source?: SourceType;
	query?: string;
	/** See `buildWhereConditions`' `contentKeptFrom`. */
	contentKeptFrom?: Date | null;
}

export interface OrganizationUsageStats {
	orgId: number;
	total_requests: number;
	total_tokens_in: number;
	total_tokens_out: number;
	total_tokens_sum: number;
	average_response_ms: number;
	total_cost: number;
	from_date: string;
	to_date: string;
	projects: ProjectUsageStats[];
}

export interface OrganizationDetailedUsageStats extends OrganizationUsageStats {
	projects: ProjectDetailedUsageStats[];
}

// ClickHouse row types
/**
 * The columns the list query names. Kept in step with `QUERIES.LOG_LIST_COLUMNS` -- adding
 * a field here without adding it there yields `undefined` at runtime, not a type error.
 */
export interface ClickHouseLogListRow {
	log_id: string;
	timestamp: string;
	source: string;
	log_lvl: string;
	log_type: string;
	description: string | null;
	orgId: number;
	project_id: number;
	prompt_id: number;
	user_id: number | null;
	api_key_id: number | null;
	testcase_id: number | null;
	trace_id: string | null;
	vendor: string;
	model: string;
	tokens_in: number;
	tokens_out: number;
	tokens_sum: number;
	cost: number;
	response_ms: number;
	tokens_in_cache_read: number;
	tokens_in_cache_write: number;
	tokens_out_reasoning: number;
	cost_in_cache_read: number;
	cost_in_cache_write: number;
	cost_out_reasoning: number;
	error_kind: string;
	key_owner: string;
}

/** The payload columns, read for one row at a time and never for a list. */
export interface ClickHouseLogDetailRow {
	log_id: string;
	in: string;
	out: string;
	memory_key: string | null;
	placeholders: Record<string, string>;
}

export interface ClickHouseCountRow {
	total: number | string;
}

// Row shape returned by `SELECT * FROM trace_spans`
export interface ClickHouseSpanRow {
	timestamp: string;
	trace_id: string;
	session_id: string;
	turn_index: number;
	span_id: string;
	parent_span_id: string | null;
	span_index: number;
	span_type: string;
	orgId: number;
	project_id: number;
	prompt_id: number;
	name: string;
	input: string;
	output: string;
	tool_args: string;
	tool_result: string;
	tool_error: string | null;
	vendor: string;
	model: string;
	tokens_in: number;
	tokens_out: number;
	cost: number;
	duration_ms: number;
	status: string;
	/**
	 * Absent on every row written before the column was added; the reader defaults
	 * those to `genum`, which is what they are.
	 */
	source?: string;
	/**
	 * Absent on every row written before these columns were added, and empty on every row
	 * whose sender supplied no such attribute. The reader defaults them to empty, which
	 * means "not recorded" -- never "none offered" or "no selection made".
	 */
	placeholders?: Record<string, string>;
	tools_offered?: string[];
	prompt_version?: string;
}

export interface ClickHouseProjectStatsRow {
	total_requests: number | string;
	total_tokens_in: number | string;
	total_tokens_out: number | string;
	total_tokens_sum: number | string;
	average_response_ms: number | string;
	total_cost: number | string;
}

export interface ClickHousePromptStatsRow {
	prompt_id: number | string;
	total_requests: number | string;
	total_tokens_in: number | string;
	total_tokens_out: number | string;
	total_tokens_sum: number | string;
	average_response_ms: number | string;
	total_cost: number | string;
	success_count: number | string;
	error_count: number | string;
	last_used: string | null;
	first_used: string | null;
}

export interface ClickHouseModelStatsRow {
	model: string;
	vendor: string;
	total_requests: number | string;
	total_tokens_in: number | string;
	total_tokens_out: number | string;
	total_tokens_sum: number | string;
	total_cost: number | string;
	average_response_ms: number | string;
}

export interface ClickHouseUserStatsRow {
	user_id: number | string;
	total_requests: number | string;
	total_tokens_sum: number | string;
	total_cost: number | string;
	last_activity: string | null;
	first_activity: string | null;
}

export interface ClickHouseApiKeyStatsRow {
	api_key_id: number | string;
	total_requests: number | string;
	total_tokens_sum: number | string;
	total_cost: number | string;
	last_activity: string | null;
}

export interface ClickHouseDailyStatsRow {
	date: string;
	total_requests: number | string;
	total_tokens: number | string;
	total_cost: number | string;
	project_id: number | string;
	source: string;
	vendor: string;
	model: string;
	requests: number | string;
	tokens: number | string;
	cost: number | string;
}

export interface ClickHouseProjectDailyStatsRow {
	date: string;
	total_requests: number | string;
	total_tokens_sum: number | string;
	total_cost: number | string;
}

// Internal types for daily stats aggregation
export interface DailyStatsAggregation {
	date: string;
	total_requests: number;
	total_tokens: number;
	total_cost: number;
	projects: Map<string, { project_id: number; requests: number; tokens: number }>;
	sources: Map<string, number>;
	modelVendorStats: ModelVendorDailyStats[];
}

export interface ModelVendorDailyStats {
	model: string;
	vendor: string;
	requests: number;
	tokens: number;
	cost: number;
}

export interface OrganizationDailyUsageStats {
	date: string;
	total_requests: number;
	total_tokens: number;
	total_cost: number;
	projects: Array<{
		project_id: number;
		requests: number;
		tokens: number;
	}>;
	sources: Array<{
		source: string;
		count: number;
	}>;
	modelVendorStats: ModelVendorDailyStats[];
}
