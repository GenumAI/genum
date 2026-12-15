/**
 * WhereBuilder - Safe WHERE clause builder with parameterized queries
 * Protects against SQL injection by using query parameters
 */

import { formatClickHouseTimestamp } from "./mappers";
import type { SourceType, LogLevel } from "./types";

// Type for query parameter values
type QueryParamValue = string | number | number[] | boolean;

export interface QueryParams {
	where: string;
	params: Record<string, QueryParamValue>;
}

export class WhereBuilder {
	private conditions: string[] = [];
	private params: Record<string, QueryParamValue> = {};
	private paramCounter = 0;

	/**
	 * Add organization ID condition
	 */
	orgId(orgId: number): this {
		return this.addCondition("orgId", orgId);
	}

	/**
	 * Add project ID condition
	 */
	projectId(projectId: number): this {
		return this.addCondition("project_id", projectId);
	}

	/**
	 * Add prompt ID condition
	 */
	promptId(promptId: number): this {
		return this.addCondition("prompt_id", promptId);
	}

	/**
	 * Add trace ID condition
	 */
	traceId(traceId: string): this {
		return this.addCondition("trace_id", traceId, "String");
	}

	/**
	 * Add multiple project IDs condition (IN clause)
	 */
	projectIds(projectIds: number[]): this {
		if (projectIds.length === 0) return this;
		const paramName = this.nextParamName();
		this.conditions.push(`project_id IN {${paramName}: Array(Int64)}`);
		this.params[paramName] = projectIds;
		return this;
	}

	/**
	 * Add date range condition.
	 *
	 * Takes instants, not day strings. It used to take `YYYY-MM-DD` and widen them to
	 * `00:00:00` / `23:59:59`, but the UI sends an instant at the user's local midnight --
	 * `2026-08-23T22:00:00.000Z` for a UTC+2 user picking the 24th. Truncating that to a
	 * day did not merely widen the window, it SHIFTED it: a day the user never picked came
	 * in at the bottom and the tail of the last picked day fell off. The extra rows were
	 * the smaller half of the problem.
	 */
	dateRange(fromDate?: Date, toDate?: Date): this {
		if (fromDate) {
			const paramName = this.nextParamName();
			this.conditions.push(`timestamp >= {${paramName}: DateTime64(3)}`);
			this.params[paramName] = formatClickHouseTimestamp(fromDate);
		}
		if (toDate) {
			const paramName = this.nextParamName();
			this.conditions.push(`timestamp <= {${paramName}: DateTime64(3)}`);
			this.params[paramName] = formatClickHouseTimestamp(toDate);
		}
		return this;
	}

	/**
	 * Pin one row's exact timestamp.
	 *
	 * Exact rather than a range because the table is `PARTITION BY toYYYYMM(timestamp)`:
	 * this is what lets a detail lookup touch one month of parts instead of every part the
	 * organisation owns.
	 */
	timestampExact(timestamp: string): this {
		const paramName = this.nextParamName();
		this.conditions.push(`timestamp = {${paramName}: DateTime64(3)}`);
		this.params[paramName] = timestamp;
		return this;
	}

	/**
	 * Add log id condition. Passed as a string: `log_id` is a `UInt64` and JSON rounds one
	 * off, so it is never turned into a JS number anywhere on the way in or out.
	 */
	logId(logId: string): this {
		const paramName = this.nextParamName();
		this.conditions.push(`log_id = {${paramName}: UInt64}`);
		this.params[paramName] = logId;
		return this;
	}

	/**
	 * Add source condition
	 */
	source(source: SourceType): this {
		return this.addCondition("source", source, "String");
	}

	/**
	 * Add log level condition
	 */
	logLevel(logLevel: LogLevel): this {
		return this.addCondition("log_lvl", logLevel, "String");
	}

	/**
	 * Add user ID condition with NULL check
	 */
	userId(userId?: number): this {
		if (userId === undefined) {
			this.conditions.push("user_id IS NOT NULL");
		} else {
			this.addCondition("user_id", userId);
		}
		return this;
	}

	/**
	 * Add text search in 'in' and 'out' fields (case-insensitive)
	 * Uses positionCaseInsensitive function which is safe for parameterized queries
	 */
	textSearch(query: string): this {
		if (!query.trim()) return this;

		const paramName = this.nextParamName();
		this.conditions.push(
			`(positionCaseInsensitive(\`in\`, {${paramName}: String}) > 0 OR positionCaseInsensitive(\`out\`, {${paramName}: String}) > 0)`,
		);
		this.params[paramName] = query;
		return this;
	}

	/**
	 * Add generic condition
	 */
	private addCondition(field: string, value: QueryParamValue, type: string = "Int64"): this {
		const paramName = this.nextParamName();
		this.conditions.push(`${field} = {${paramName}: ${type}}`);
		this.params[paramName] = value;
		return this;
	}

	/**
	 * Build final WHERE clause and parameters
	 */
	build(): QueryParams {
		return {
			where: this.conditions.length > 0 ? this.conditions.join(" AND ") : "1=1",
			params: this.params,
		};
	}

	/**
	 * Generate next parameter name
	 */
	private nextParamName(): string {
		return `param_${this.paramCounter++}`;
	}

	/**
	 * Static helper to create builder with orgId (most common case)
	 */
	static forOrg(orgId: number): WhereBuilder {
		return new WhereBuilder().orgId(orgId);
	}
}

// Helper function to build WHERE conditions using WhereBuilder
export function buildWhereConditions(
	orgId: number,
	projectId?: number,
	promptId?: number,
	fromDate?: Date,
	toDate?: Date,
	source?: SourceType,
	logLevel?: LogLevel,
	projectIds?: number[],
	query?: string,
	/**
	 * LOG_CONTENT_RETENTION_DAYS' `contentExpiredBefore`: rows older than this may have lost
	 * their content, so a log LIST does not show them. Raises the lower bound to the later of
	 * the two, in the same WHERE the COUNT uses, so totals and pages agree. Only the list
	 * queries pass it; stats and alerts count every row, content or not.
	 */
	contentKeptFrom?: Date | null,
) {
	const builder = WhereBuilder.forOrg(orgId);

	if (projectId !== undefined) {
		builder.projectId(projectId);
	}

	if (promptId !== undefined) {
		builder.promptId(promptId);
	}

	if (projectIds !== undefined && projectIds.length > 0) {
		builder.projectIds(projectIds);
	}

	builder.dateRange(laterOf(fromDate, contentKeptFrom ?? undefined), toDate);

	if (source) {
		builder.source(source);
	}

	if (logLevel) {
		builder.logLevel(logLevel);
	}

	if (query?.trim()) {
		builder.textSearch(query);
	}

	return builder.build();
}

function laterOf(a?: Date, b?: Date): Date | undefined {
	if (!a) return b;
	if (!b) return a;
	return a.getTime() >= b.getTime() ? a : b;
}
