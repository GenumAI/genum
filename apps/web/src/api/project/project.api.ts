import { apiClient, type ApiRequestConfig } from "../client";
import type { OrganizationRole } from "../organization";
import type { Log, LogDetail, LogsResponse, PromptName } from "@/types/logs";
import type { TraceSpansResponse } from "@/types/spans";
import { getBrowserTimeZone } from "@/lib/timezone";

// ============================================================================
// Enums
// ============================================================================

export enum ProjectRole {
	ADMIN = "ADMIN",
	MEMBER = "MEMBER",
}

// ============================================================================
// Types
// ============================================================================

export interface UsageDailyStat {
	date: string;
	total_requests: number;
	total_tokens_sum: number;
	total_cost: number;
}

export type UsageDailyStatField = Exclude<keyof UsageDailyStat, "date">;

export interface UsagePromptStat {
	prompt_id: number;
	total_requests: number;
	total_tokens_in: number;
	total_tokens_out: number;
	total_tokens_sum: number;
	average_response_ms: number;
	total_cost: number;
	success_rate: number;
	error_rate: number;
	last_used: string;
	first_used: string;
}

export interface UsageModelStat {
	model: string;
	vendor: string;
	total_requests: number;
	total_tokens_in: number;
	total_tokens_out: number;
	total_tokens_sum: number;
	total_cost: number;
	average_response_ms: number;
}

export interface UsageUserStat {
	user_id: number;
	total_requests: number;
	total_tokens_sum: number;
	total_cost: number;
	last_activity: string;
	first_activity: string;
	user_name?: string | null;
}

export interface UsageApiKeyStat {
	api_key_id: number;
	total_requests: number;
	total_tokens_sum: number;
	total_cost: number;
	last_activity: string | null;
	api_key_name?: string | null;
}

export interface UsageData {
	project_id: number;
	orgId: number;
	total_requests: number;
	total_tokens_in: number;
	total_tokens_out: number;
	total_tokens_sum: number;
	total_cost: number;
	average_response_ms: number;
	from_date: string;
	to_date: string;
	daily_stats: UsageDailyStat[];
	prompts: UsagePromptStat[];
	models: UsageModelStat[];
	users: UsageUserStat[];
	api_keys: UsageApiKeyStat[];
	promptNames: PromptName[];
}

export interface LogsQueryParams {
	page?: number;
	pageSize?: number;
	fromDate?: string;
	toDate?: string;
	logLevel?: string;
	model?: string;
	source?: string;
	promptId?: number | string;
	query?: string;
}

/** Canonical shape lives in `@/types/logs`; re-exported so the three copies cannot drift. */
export type { Log, LogDetail, LogsResponse };

export interface ProjectAPIKey {
	id: string | number;
	name: string;
	publicKey: string;
	createdAt: string;
	lastUsed?: string;
	author: {
		id: number;
		name: string;
		email: string;
		picture?: string;
		avatar?: string;
	};
}

export interface CreateAPIKeyData {
	name: string;
}

export interface CreateAPIKeyResponse {
	apiKey: {
		key: string;
	};
}

export interface ProjectMember {
	id: number;
	organizationId?: number;
	userId?: number;
	projectId?: number;
	role: ProjectRole;
	orgRole?: OrganizationRole | null;
	user: {
		id: number;
		email: string;
		name: string;
		picture?: string;
	};
}

export interface AddMemberData {
	userId: number;
	role: ProjectRole;
}

export interface UpdateMemberRoleData {
	role: ProjectRole;
}

export interface Project {
	id: number;
	name: string;
	description: string;
	initial: boolean;
	organizationId: number;
	createdAt?: string;
	author?: {
		name: string;
		email: string;
	};
}

export interface UpdateProjectData {
	name: string;
	description: string;
}

// ============================================================================
// Project API
// ============================================================================

export const projectApi = {
	// ============================================================================
	// Project Details API
	// ============================================================================

	/**
	 * Get project details
	 */
	getProject: async (config?: ApiRequestConfig): Promise<{ project: Project }> => {
		const response = await apiClient.get<{ project: Project }>("/project", config);
		return response.data;
	},

	/**
	 * Update project details
	 */
	updateProject: async (
		data: UpdateProjectData,
		config?: ApiRequestConfig,
	): Promise<{ project: Project }> => {
		const response = await apiClient.put<{ project: Project }>("/project", data, config);
		return response.data;
	},

	// ============================================================================
	// Usage API
	// ============================================================================

	/**
	 * Get project usage statistics
	 */
	getUsage: async (
		fromDate: string,
		toDate: string,
		config?: ApiRequestConfig,
	): Promise<UsageData> => {
		const params = new URLSearchParams({ fromDate, toDate, timeZone: getBrowserTimeZone() });
		const response = await apiClient.get<UsageData>(`/project/usage_v2?${params}`, config);
		return response.data;
	},

	// ============================================================================
	// Logs API
	// ============================================================================

	/**
	 * Get project logs
	 */
	getLogs: async (params?: LogsQueryParams, config?: ApiRequestConfig): Promise<LogsResponse> => {
		const queryParams = new URLSearchParams();
		if (params) {
			Object.entries(params).forEach(([key, value]) => {
				if (value !== undefined && value !== null) {
					queryParams.append(key, String(value));
				}
			});
		}
		const queryString = queryParams.toString();
		const url = `/project/logs${queryString ? `?${queryString}` : ""}`;
		const response = await apiClient.get<LogsResponse>(url, config);
		return response.data;
	},

	/**
	 * Get the spans of one recorded session across all of its turns, ordered by
	 * `turn_index` then `span_index`. "Trace" in this name and endpoint means session --
	 * the wire vocabulary was kept for this HTTP surface, but a session's turns are each
	 * their own trace internally.
	 *
	 * The org and project scope is not passed here -- the axios interceptor injects it as
	 * `lab-org-id` / `lab-proj-id`, and the backend re-applies it to the query, so a
	 * trace_id from another org's run simply matches nothing.
	 */
	getTraceSpans: async (
		traceId: string,
		config?: ApiRequestConfig,
	): Promise<TraceSpansResponse> => {
		const response = await apiClient.get<TraceSpansResponse>(
			`/project/traces/${encodeURIComponent(traceId)}/spans`,
			config,
		);
		return response.data;
	},

	/**
	 * The payload of one log row on the project logs page. See `promptApi.getLogDetail`.
	 */
	getLogDetail: async (
		params: { logId: string; timestamp: string },
		config?: ApiRequestConfig,
	): Promise<LogDetail> => {
		const queryString = new URLSearchParams(params).toString();
		const response = await apiClient.get<LogDetail>(
			`/project/logs/detail?${queryString}`,
			config,
		);
		return response.data;
	},

	// ============================================================================
	// API Keys API
	// ============================================================================

	/**
	 * Get all API keys for the project
	 */
	getAPIKeys: async (config?: ApiRequestConfig): Promise<{ apiKeys: ProjectAPIKey[] }> => {
		const response = await apiClient.get<{ apiKeys: ProjectAPIKey[] }>(
			"/project/api-keys",
			config,
		);
		return response.data;
	},

	/**
	 * Create a new API key
	 */
	createAPIKey: async (
		data: CreateAPIKeyData,
		config?: ApiRequestConfig,
	): Promise<CreateAPIKeyResponse> => {
		const response = await apiClient.post<CreateAPIKeyResponse>(
			"/project/api-keys",
			data,
			config,
		);
		return response.data;
	},

	/**
	 * Delete an API key
	 */
	deleteAPIKey: async (keyId: number | string, config?: ApiRequestConfig): Promise<void> => {
		await apiClient.delete(`/project/api-keys/${keyId}`, config);
	},

	// ============================================================================
	// Members API
	// ============================================================================

	/**
	 * Get all members of the project
	 */
	getMembers: async (config?: ApiRequestConfig): Promise<{ members: ProjectMember[] }> => {
		const response = await apiClient.get<{ members: ProjectMember[] }>(
			"/project/members",
			config,
		);
		return response.data;
	},

	/**
	 * Add a member to the project
	 */
	addMember: async (data: AddMemberData, config?: ApiRequestConfig): Promise<void> => {
		await apiClient.post("/project/members", data, config);
	},

	/**
	 * Update a member's role
	 */
	updateMemberRole: async (
		memberId: number | string,
		data: UpdateMemberRoleData,
		config?: ApiRequestConfig,
	): Promise<void> => {
		await apiClient.put(`/project/members/${memberId}/role`, data, config);
	},

	/**
	 * Remove a member from the project
	 */
	deleteMember: async (memberId: number | string, config?: ApiRequestConfig): Promise<void> => {
		await apiClient.delete(`/project/members/${memberId}`, config);
	},
};
