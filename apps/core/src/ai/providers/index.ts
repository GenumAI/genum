import type { FileInput } from "@/services/file.service";
import type { ModelConfigParameters } from "../models/types";
import type { Prices } from "../models/pricing";

export * from "./openai/generate";
export * from "./gemini/generate";
export * from "./deepseek/generate";

export type ProviderRequest = {
	apikey: string;
	instruction: string;
	question: string;
	model: string;
	parameters: ModelConfigParameters;
	files?: FileInput[];
	baseUrl?: string; // For custom OpenAI-compatible providers
	/** Connection-checked fetch for a custom provider on cloud (see utils/egress). */
	fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
	messages?: ConversationMessage[];
};

/**
 * One tool call, in the same shape for every vendor. Each provider returns tool calls
 * differently -- OpenAI as `function_call` items, Anthropic as `tool_use` blocks,
 * DeepSeek as `tool_calls`, Gemini as `functionCall` parts -- and each used to flatten
 * them into `answer` as vendor-specific JSON, which is why an assertion on an argument
 * was impossible.
 */
export type ToolCall = {
	id: string;
	name: string;
	args: Record<string, unknown>;
};

/**
 * Turns after the opening question. Absent for a single-shot run, which is every
 * caller that existed before agentic replay.
 */
export type ConversationMessage =
	| { role: "assistant"; content: string; toolCalls?: ToolCall[] }
	| { role: "tool"; toolCallId: string; name: string; content: string }
	/** A reply the human typed after the model answered -- the next turn's question. */
	| { role: "user"; content: string };

/**
 * A run's token usage, the same shape for every vendor. Totals include their parts, as the
 * OpenTelemetry GenAI conventions have it: a vendor that reports a part beside its total
 * rather than inside it has that part added in by its adapter.
 */
export type TokenUsage = {
	/** Every input token, cache read and cache write included. */
	prompt: number;
	/** Every output token, reasoning included. */
	completion: number;
	total: number;
	/** Input tokens served from the vendor's cache. A subset of `prompt`. */
	cacheRead: number;
	/** Input tokens written to the vendor's cache. A subset of `prompt`. */
	cacheWrite: number;
	/** Output tokens spent on reasoning. A subset of `completion`; 0 when the vendor does not report it. */
	reasoning: number;
};

export type ProviderResponse = {
	answer: string;
	/** Present when the model asked for tools. `answer` keeps its legacy value regardless. */
	toolCalls?: ToolCall[];
	tokens: TokenUsage;
	response_time_ms: number;
	chainOfThoughts?: string;
	status?: string;
};

/** USD for one run. `prompt` includes both cache parts and `completion` includes `reasoning`. */
export type RunCost = {
	prompt: number;
	completion: number;
	total: number;
	cacheRead: number;
	cacheWrite: number;
	reasoning: number;
};

const TOKENS_PER_UNIT = 1_000_000;

export function calculateCost(tokens: TokenUsage, prices: Prices): RunCost {
	// Clamped: a vendor that reports more cache tokens than input tokens must not produce a
	// negative cost.
	const uncached = Math.max(0, tokens.prompt - tokens.cacheRead - tokens.cacheWrite);
	const cacheRead = (tokens.cacheRead / TOKENS_PER_UNIT) * prices.cacheRead;
	const cacheWrite = (tokens.cacheWrite / TOKENS_PER_UNIT) * prices.cacheWrite;
	const prompt = (uncached / TOKENS_PER_UNIT) * prices.prompt + cacheRead + cacheWrite;
	const completion = (tokens.completion / TOKENS_PER_UNIT) * prices.completion;
	// Every vendor bills reasoning at the output rate: this is its share, not an extra charge.
	const reasoning = (tokens.reasoning / TOKENS_PER_UNIT) * prices.completion;

	return { prompt, completion, total: prompt + completion, cacheRead, cacheWrite, reasoning };
}

// Function to handle JSON schema that might be stored as a string
function parseJsonSchema(schema: string | unknown): unknown {
	if (typeof schema === "string") {
		try {
			// Parse the string representation of JSON while preserving order
			return JSON.parse(schema);
		} catch (error) {
			console.error("Error parsing JSON schema string:", error);
			return schema; // Return original if parsing fails
		}
	}

	// If it's already an object, return as is
	return schema;
}

// Function to preserve order in JSON schema
function preserveJsonOrder(jsonObj: unknown): unknown {
	// If it's null or not an object, return as is
	if (jsonObj === null || typeof jsonObj !== "object") {
		return jsonObj;
	}

	// If it's an array, process each element
	if (Array.isArray(jsonObj)) {
		return jsonObj.map((item) => preserveJsonOrder(item));
	}

	// For objects, use Map to maintain insertion order
	const orderedMap = new Map<string, unknown>();

	// First add all keys in their original order
	// Type assertion: we know jsonObj is an object (not array, not null) at this point
	const recordObj = jsonObj as Record<string, unknown>;
	Object.keys(recordObj).forEach((key) => {
		orderedMap.set(key, preserveJsonOrder(recordObj[key]));
	});

	// Convert Map back to object while preserving order
	return Object.fromEntries(orderedMap);
}

export function normalizeJsonSchema(schema: string): Record<string, unknown> {
	const parsedSchema = parseJsonSchema(schema);

	// Preserve the property order
	// Type assertion: JSON schema should be an object, not a primitive or array
	return preserveJsonOrder(parsedSchema) as Record<string, unknown>;
}
