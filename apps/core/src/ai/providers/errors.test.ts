import { describe, it, expect } from "vitest";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { ApiError } from "@google/genai";
import { ErrorKind } from "@/services/logger/types";
import { classifyProviderError } from "./errors";

const openai = (status: number, error: Record<string, unknown>) =>
	OpenAI.APIError.generate(status, { error }, undefined, new Headers());

const anthropic = (status: number | undefined, type: string, message: string) =>
	Anthropic.APIError.generate(
		status,
		{ type: "error", error: { type, message } },
		undefined,
		status === undefined ? undefined : new Headers(),
	);

const gemini = (status: number, error: Record<string, unknown>) =>
	new ApiError({ status, message: JSON.stringify({ error }) });

describe("classifyProviderError", () => {
	it.each<[string, unknown, ErrorKind]>([
		// openai (also DeepSeek and custom OpenAI-compatible)
		[
			"openai 429 insufficient_quota is billing, not a rate limit",
			openai(429, {
				code: "insufficient_quota",
				type: "insufficient_quota",
				message: "You exceeded your current quota",
			}),
			ErrorKind.providerBilling,
		],
		[
			"openai billing_hard_limit_reached",
			openai(400, { code: "billing_hard_limit_reached", message: "limit" }),
			ErrorKind.providerBilling,
		],
		[
			"openai billing_not_active by type",
			openai(400, { type: "billing_not_active", message: "inactive" }),
			ErrorKind.providerBilling,
		],
		[
			"deepseek 402",
			openai(402, { message: "Insufficient Balance" }),
			ErrorKind.providerBilling,
		],
		["openai 401", openai(401, { code: "invalid_api_key" }), ErrorKind.providerAuth],
		["openai 403", openai(403, { message: "forbidden" }), ErrorKind.providerAuth],
		["openai 404", openai(404, { message: "nope" }), ErrorKind.providerModelGone],
		[
			"openai model_not_found code",
			openai(400, { code: "model_not_found", message: "gone" }),
			ErrorKind.providerModelGone,
		],
		[
			"deepseek 400 Model Not Exist",
			openai(400, { message: "Model Not Exist" }),
			ErrorKind.providerModelGone,
		],
		[
			"openai plain 429",
			openai(429, { code: "rate_limit_exceeded", message: "slow down" }),
			ErrorKind.rateLimited,
		],
		["openai 500", openai(500, { message: "boom" }), ErrorKind.providerError],
		[
			"openai plain 400",
			openai(400, { message: "bad request" }),
			ErrorKind.providerError,
		],
		[
			"openai connection error",
			new OpenAI.APIConnectionError({ message: "ECONNRESET" }),
			ErrorKind.providerError,
		],
		// anthropic
		[
			"anthropic billing_error body",
			anthropic(400, "billing_error", "billing"),
			ErrorKind.providerBilling,
		],
		["anthropic 402", anthropic(402, "x", "pay"), ErrorKind.providerBilling],
		[
			"anthropic credit balance",
			anthropic(
				400,
				"invalid_request_error",
				"Your credit balance is too low to access the Anthropic API.",
			),
			ErrorKind.providerBilling,
		],
		["anthropic 401", anthropic(401, "authentication_error", "bad key"), ErrorKind.providerAuth],
		["anthropic 403", anthropic(403, "permission_error", "no"), ErrorKind.providerAuth],
		["anthropic 404", anthropic(404, "not_found_error", "model"), ErrorKind.providerModelGone],
		["anthropic 429", anthropic(429, "rate_limit_error", "slow"), ErrorKind.rateLimited],
		["anthropic 529 overloaded", anthropic(529, "overloaded_error", "o"), ErrorKind.providerError],
		["anthropic 500", anthropic(500, "api_error", "x"), ErrorKind.providerError],
		[
			"anthropic mid-stream overloaded",
			anthropic(undefined, "overloaded_error", "Overloaded"),
			ErrorKind.providerError,
		],
		[
			"anthropic plain 400",
			anthropic(400, "invalid_request_error", "max_tokens: too large"),
			ErrorKind.providerError,
		],
		[
			"anthropic connection error",
			new Anthropic.APIConnectionError({ message: "ECONNRESET" }),
			ErrorKind.providerError,
		],
		// gemini
		[
			"gemini API_KEY_INVALID",
			gemini(400, {
				code: 400,
				message: "API key not valid. Please pass a valid API key.",
				status: "INVALID_ARGUMENT",
				details: [{ reason: "API_KEY_INVALID" }],
			}),
			ErrorKind.providerAuth,
		],
		[
			"gemini 403",
			gemini(403, { code: 403, message: "denied", status: "PERMISSION_DENIED" }),
			ErrorKind.providerAuth,
		],
		[
			"gemini FAILED_PRECONDITION",
			gemini(400, {
				code: 400,
				message:
					"Gemini API free tier is not available in your country. Please enable billing on your project",
				status: "FAILED_PRECONDITION",
			}),
			ErrorKind.providerBilling,
		],
		[
			"gemini unsupported location",
			gemini(400, {
				code: 400,
				message: "User location is not supported for the API use.",
				status: "FAILED_PRECONDITION",
			}),
			ErrorKind.providerError,
		],
		[
			"gemini prepayment depleted",
			gemini(429, {
				code: 429,
				message: "Your prepayment credits are depleted.",
				status: "RESOURCE_EXHAUSTED",
			}),
			ErrorKind.providerBilling,
		],
		[
			"gemini 404",
			gemini(404, { code: 404, message: "model", status: "NOT_FOUND" }),
			ErrorKind.providerModelGone,
		],
		[
			"gemini 429",
			gemini(429, { code: 429, message: "quota", status: "RESOURCE_EXHAUSTED" }),
			ErrorKind.rateLimited,
		],
		[
			"gemini 503",
			gemini(503, { code: 503, message: "unavailable", status: "UNAVAILABLE" }),
			ErrorKind.providerError,
		],
		[
			"gemini non-JSON message",
			new ApiError({ status: 500, message: "plain text" }),
			ErrorKind.providerError,
		],
		// everything else
		["plain Error", new Error("No answer from Anthropic"), ErrorKind.other],
		["openai refused", new Error("OpenAI refused to answer"), ErrorKind.other],
		["a string", "boom", ErrorKind.other],
		["undefined", undefined, ErrorKind.other],
	])("%s", (_label, error, expected) => {
		expect(classifyProviderError(error)).toBe(expected);
	});
});
