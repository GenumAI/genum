import { APIError as AnthropicAPIError } from "@anthropic-ai/sdk";
import { ApiError as GeminiApiError } from "@google/genai";
import { APIError as OpenAIAPIError } from "openai";
import { ErrorKind } from "@/services/logger/types";

const OPENAI_BILLING = new Set([
	"insufficient_quota",
	"billing_hard_limit_reached",
	"billing_not_active",
]);

function classifyOpenAI(err: OpenAIAPIError): ErrorKind {
	const status = err.status;
	if (
		(err.code && OPENAI_BILLING.has(err.code)) ||
		(err.type && OPENAI_BILLING.has(err.type)) ||
		status === 402
	) {
		return ErrorKind.providerBilling;
	}
	if (status === 401 || status === 403) return ErrorKind.providerAuth;
	if (
		status === 404 ||
		err.code === "model_not_found" ||
		(status === 400 && /model not exist/i.test(err.message))
	) {
		return ErrorKind.providerModelGone;
	}
	if (status === 429) return ErrorKind.rateLimited;
	return ErrorKind.providerError;
}

function anthropicBodyType(err: AnthropicAPIError): string | undefined {
	const body = err.error as { error?: { type?: unknown } } | undefined;
	const type = body?.error?.type;
	return typeof type === "string" ? type : undefined;
}

function classifyAnthropic(err: AnthropicAPIError): ErrorKind {
	const status = err.status;
	const type = anthropicBodyType(err);
	if (
		type === "billing_error" ||
		status === 402 ||
		(status === 400 && /credit balance is too low/i.test(err.message))
	) {
		return ErrorKind.providerBilling;
	}
	if (
		status === 401 ||
		status === 403 ||
		type === "authentication_error" ||
		type === "permission_error"
	) {
		return ErrorKind.providerAuth;
	}
	if (status === 404 || type === "not_found_error") return ErrorKind.providerModelGone;
	if (status === 429 || type === "rate_limit_error") return ErrorKind.rateLimited;
	return ErrorKind.providerError;
}

/** Gemini's `ApiError.message` is the JSON-stringified body; read its `error.status` leniently. */
function geminiBodyStatus(err: GeminiApiError): string | undefined {
	try {
		const status = (JSON.parse(err.message) as { error?: { status?: unknown } })?.error?.status;
		return typeof status === "string" ? status : undefined;
	} catch {
		return undefined;
	}
}

function classifyGemini(err: GeminiApiError): ErrorKind {
	const status = err.status;
	const message = err.message;
	// Also a 400 FAILED_PRECONDITION, but a region restriction, not a billing problem.
	if (status === 400 && /location is not supported/i.test(message)) {
		return ErrorKind.providerError;
	}
	if (
		(status === 400 &&
			(geminiBodyStatus(err) === "FAILED_PRECONDITION" ||
				/FAILED_PRECONDITION/.test(message))) ||
		(status === 429 && /prepayment credits are depleted/i.test(message))
	) {
		return ErrorKind.providerBilling;
	}
	if (
		status === 401 ||
		status === 403 ||
		(status === 400 && /API_KEY_INVALID|API key not valid/.test(message))
	) {
		return ErrorKind.providerAuth;
	}
	if (status === 404) return ErrorKind.providerModelGone;
	if (status === 429) return ErrorKind.rateLimited;
	return ErrorKind.providerError;
}

/**
 * Maps an error thrown by a vendor SDK to the kind of failure it was, so it can be routed
 * to whoever can fix it. The mapping is the builder's call from the spec (section 3).
 *
 * The ORDER within each vendor matters: billing is checked before the status, because a
 * 429 `insufficient_quota` is a spent balance, not a rate limit. Anything that is not a
 * vendor SDK error, including our own "No answer from ..." errors, is `other`.
 */
/** Whether the error is a vendor SDK's own API error (its message is about the caller's request). */
export function isProviderApiError(error: unknown): boolean {
	return (
		error instanceof OpenAIAPIError ||
		error instanceof AnthropicAPIError ||
		error instanceof GeminiApiError
	);
}

export function classifyProviderError(error: unknown): ErrorKind {
	if (error instanceof OpenAIAPIError) return classifyOpenAI(error);
	if (error instanceof AnthropicAPIError) return classifyAnthropic(error);
	if (error instanceof GeminiApiError) return classifyGemini(error);
	return ErrorKind.other;
}
