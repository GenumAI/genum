import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Request, Response } from "express";
import type { ConversationMessage } from "@/ai/providers";

vi.mock("@/env", () => ({
	env: { FRONTEND_URL: "https://lab.genum.ai", INSTANCE_TYPE: "local" },
}));

vi.mock("@/database/db", () => ({
	db: {
		organization: {
			getQuotaByOrgId: vi.fn(),
			chargeQuota: vi.fn(),
		},
		languageModels: { getModelById: vi.fn(), isModelDisabled: vi.fn() },
		providerKeys: { getApiKeyById: vi.fn() },
		placeholders: { getPlaceholdersByPromptID: vi.fn() },
	},
}));

vi.mock("@/services/quota/send", () => ({ noticeQuotaInBackground: vi.fn() }));

vi.mock("@/services/access/AccessService", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/services/access/AccessService")>()),
	getApiKeyByQuota: vi.fn(),
}));

// Resolves, because the caller no longer awaits it: `recordUsage` fires the write off the
// critical path and attaches a `.catch`, so a mock returning `undefined` would blow up
// inside the runner rather than exercising it.
vi.mock("@/services/logger/logger", () => ({ logUsage: vi.fn(async () => {}) }));

vi.mock("@/ai/providers", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/ai/providers")>()),
	generateOpenAI: vi.fn(),
	generateGemini: vi.fn(),
	generateDeepSeek: vi.fn(),
}));

import { db } from "@/database/db";
import OpenAI from "openai";
import { getApiKeyByQuota, ProviderKeyMissingError } from "@/services/access/AccessService";
import { logUsage } from "@/services/logger/logger";
import { generateOpenAI } from "@/ai/providers";
import { noticeQuotaInBackground } from "@/services/quota/send";
import { callPromptModel, runPrompt } from "./run";
import { env } from "@/env";
import { errorHandler } from "@/utils/errorHandler";
import type { runPromptParams } from "./types";
import { KeyOwner, SourceType } from "@/services/logger";

const PROMPT = {
	id: 7,
	value: "do this",
	languageModelId: 3,
	languageModelConfig: {},
} as unknown as runPromptParams["prompt"];

function params(): runPromptParams {
	return {
		prompt: PROMPT,
		question: "what is the weather",
		source: SourceType.testcase,
		userOrgId: 1,
		userProjectId: 2,
		user_id: 4,
	};
}

function completion(overrides: Record<string, unknown> = {}) {
	return {
		answer: "the answer",
		tokens: { prompt: 10, completion: 5, total: 15, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
		response_time_ms: 12,
		...overrides,
	};
}

describe("runPrompt / callPromptModel share one resolution", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(db.organization.getQuotaByOrgId).mockResolvedValue({ id: 1 } as never);
		vi.mocked(db.languageModels.isModelDisabled).mockResolvedValue(false as never);
		vi.mocked(db.languageModels.getModelById).mockResolvedValue({
			id: 3,
			name: "gpt-4o",
			vendor: "OPENAI",
			promptPrice: 1,
			completionPrice: 2,
			apiKeyId: null,
		} as never);
		vi.mocked(db.placeholders.getPlaceholdersByPromptID).mockResolvedValue([] as never);
		vi.mocked(getApiKeyByQuota).mockResolvedValue({
			apiKey: { key: "sk-test" },
			quotaUsed: true,
			keyOwner: "genum",
		} as never);
		vi.mocked(generateOpenAI).mockResolvedValue(completion() as never);
	});

	it("sends no `messages` for a plain run, exactly as before", async () => {
		const run = await runPrompt(params());

		expect(run.answer).toBe("the answer");
		expect(vi.mocked(generateOpenAI).mock.calls[0][0].messages).toBeUndefined();
		// The behaviour a plain run has always had: quota charged, usage logged once.
		expect(db.organization.chargeQuota).toHaveBeenCalledTimes(1);
		expect(logUsage).toHaveBeenCalledTimes(1);
	});

	it("passes the conversation through and resolves the run the same way", async () => {
		const messages: ConversationMessage[] = [
			{ role: "assistant", content: "", toolCalls: [{ id: "c1", name: "t", args: {} }] },
			{ role: "tool", toolCallId: "c1", name: "t", content: "42" },
		];

		await callPromptModel(params(), messages);

		const request = vi.mocked(generateOpenAI).mock.calls[0][0];
		expect(request.messages).toEqual(messages);
		// Same model, same key, same rendered instruction as the plain run above --
		// a replayed turn that resolved differently would silently invalidate the test
		// it is supposed to be asserting.
		expect(db.languageModels.getModelById).toHaveBeenCalledWith(PROMPT.languageModelId);
		expect(request.apikey).toBe("sk-test");
		expect(request.model).toBe("gpt-4o");
		expect(request.instruction).toContain("do this");
	});

	it("charges quota and logs a replayed turn like any other run", async () => {
		await callPromptModel(params(), []);

		expect(db.organization.chargeQuota).toHaveBeenCalledTimes(1);
		expect(logUsage).toHaveBeenCalledTimes(1);
	});

	it("returns the tool calls the model asked for", async () => {
		const toolCalls = [{ id: "c1", name: "get_weather", args: { city: "Berlin" } }];
		vi.mocked(generateOpenAI).mockResolvedValue(completion({ toolCalls }) as never);

		const turn = await callPromptModel(params(), []);

		expect(turn.toolCalls).toEqual(toolCalls);
	});

	it("hands the usage document over instead of logging it, but still charges quota", async () => {
		const collected: unknown[] = [];

		await callPromptModel({ ...params(), collectUsage: (doc) => collected.push(doc) }, []);

		// The caller writes one root row for the whole run; N turns must not become N
		// rows. The turn is still a real provider call, so quota is still charged.
		expect(logUsage).not.toHaveBeenCalled();
		expect(db.organization.chargeQuota).toHaveBeenCalledTimes(1);
		expect(collected).toEqual([
			expect.objectContaining({
				vendor: "OPENAI",
				model: "gpt-4o",
				tokens_in: 10,
				tokens_out: 5,
				tokens_sum: 15,
				out: "the answer",
			}),
		]);
	});

	it("still logs a failed turn even when usage is collected", async () => {
		// The exception propagates and the collector never gets to write anything, so
		// suppressing this row too would lose the failure entirely.
		vi.mocked(generateOpenAI).mockRejectedValue(new Error("provider down"));
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(
			callPromptModel({ ...params(), collectUsage: () => {} }, []),
		).rejects.toThrow("provider down");

		consoleError.mockRestore();
		expect(logUsage).toHaveBeenCalledTimes(1);
		expect(vi.mocked(logUsage).mock.calls[0][0].log_type).toBe("ae");
	});

	it("still logs the error and rethrows when the provider fails", async () => {
		vi.mocked(generateOpenAI).mockRejectedValue(new Error("provider down"));
		// runPrompt console.errors the failure; keep the suite's output clean.
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(runPrompt(params())).rejects.toThrow("provider down");

		consoleError.mockRestore();
		expect(logUsage).toHaveBeenCalledTimes(1);
		expect(vi.mocked(logUsage).mock.calls[0][0].description).toBe("provider down");
		// A plain Error is not a vendor error.
		expect(vi.mocked(logUsage).mock.calls[0][0].error_kind).toBe("other");
		expect(db.organization.chargeQuota).not.toHaveBeenCalled();
	});

	// The vendor would refuse it too, but with an error that names neither a date nor a way out,
	// and only after a key and quota were spent finding that out.
	it("refuses a retired model before calling the vendor", async () => {
		vi.mocked(db.languageModels.getModelById).mockResolvedValue({
			id: 3,
			name: "claude-sonnet-4-0",
			vendor: "ANTHROPIC",
			promptPrice: 3,
			completionPrice: 15,
			apiKeyId: null,
		} as never);

		await expect(runPrompt(params())).rejects.toMatchObject({
			statusCode: 400,
			message: expect.stringContaining("Claude Sonnet 4.0 was shut down by Anthropic"),
		});
		expect(getApiKeyByQuota).not.toHaveBeenCalled();
		expect(db.organization.chargeQuota).not.toHaveBeenCalled();
	});

	describe("failure recording", () => {
		const RETIRED_MODEL = {
			id: 3,
			name: "claude-sonnet-4-0",
			vendor: "ANTHROPIC",
			promptPrice: 3,
			completionPrice: 15,
			apiKeyId: null,
		};

		it("logs a retired-model refusal as an error, and still refuses with the same 400", async () => {
			vi.mocked(db.languageModels.getModelById).mockResolvedValue(RETIRED_MODEL as never);

			await expect(runPrompt(params())).rejects.toMatchObject({
				statusCode: 400,
				message: expect.stringContaining("Claude Sonnet 4.0 was shut down by Anthropic"),
			});

			expect(logUsage).toHaveBeenCalledTimes(1);
			expect(vi.mocked(logUsage).mock.calls[0][0]).toMatchObject({
				log_lvl: "ERROR",
				log_type: "pre",
				error_kind: "model_retired",
				vendor: "ANTHROPIC",
				model: "claude-sonnet-4-0",
				cost: 0,
				in: "what is the weather",
				out: "",
			});
			expect(vi.mocked(logUsage).mock.calls[0][0].key_owner).toBeUndefined();
		});

		it("logs a disabled-model refusal", async () => {
			vi.mocked(db.languageModels.isModelDisabled).mockResolvedValue(true as never);

			await expect(runPrompt(params())).rejects.toMatchObject({
				statusCode: 400,
				message: "This model is disabled for your organization. Please contact your administrator.",
			});

			expect(vi.mocked(logUsage).mock.calls[0][0]).toMatchObject({
				log_lvl: "ERROR",
				log_type: "pre",
				error_kind: "model_disabled",
			});
		});

		it("logs a missing Genum key as no_provider_key owned by genum and still fails the same way", async () => {
			vi.mocked(getApiKeyByQuota).mockRejectedValue(
				new ProviderKeyMissingError("System API key not found for OPENAI", KeyOwner.genum),
			);

			const err = await runPrompt(params()).catch((e) => e);

			expect(err).toBeInstanceOf(ProviderKeyMissingError);
			expect(err.statusCode).toBe(500); // an operator fault: errorHandler answers 500
			expect(logUsage).toHaveBeenCalledTimes(1);
			expect(vi.mocked(logUsage).mock.calls[0][0]).toMatchObject({
				log_lvl: "ERROR",
				log_type: "pre",
				error_kind: "no_provider_key",
				key_owner: "genum",
				description: "System API key not found for OPENAI",
			});
			expect(generateOpenAI).not.toHaveBeenCalled();
		});

		it("logs an organization's missing key as no_provider_key owned by org and rethrows the same 400", async () => {
			const missing = new ProviderKeyMissingError(
				"No OPENAI API key: this organization's Genum quota is used up and it has no OPENAI key of its own. Add one in the organization settings.",
				KeyOwner.org,
			);
			vi.mocked(getApiKeyByQuota).mockRejectedValue(missing);

			const err = await runPrompt(params()).catch((e) => e);

			expect(err).toBe(missing);
			expect(err.statusCode).toBe(400);
			expect(logUsage).toHaveBeenCalledTimes(1);
			expect(vi.mocked(logUsage).mock.calls[0][0]).toMatchObject({
				log_lvl: "ERROR",
				log_type: "pre",
				error_kind: "no_provider_key",
				key_owner: "org",
				description: missing.message,
			});
			expect(generateOpenAI).not.toHaveBeenCalled();
		});

		it("does not log an unrelated failure of the key lookup", async () => {
			vi.mocked(getApiKeyByQuota).mockRejectedValue(new Error("db down"));

			await expect(runPrompt(params())).rejects.toThrow("db down");

			expect(logUsage).not.toHaveBeenCalled();
		});

		it("logs a custom provider's missing key as owned by custom", async () => {
			vi.mocked(db.languageModels.getModelById).mockResolvedValue({
				id: 3,
				name: "my-model",
				vendor: "CUSTOM_OPENAI_COMPATIBLE",
				promptPrice: 1,
				completionPrice: 2,
				apiKeyId: 9,
			} as never);
			vi.mocked(db.providerKeys.getApiKeyById).mockResolvedValue(null as never);

			await expect(runPrompt(params())).rejects.toMatchObject({
				statusCode: 400,
				message: "Custom provider API key not found",
			});

			expect(vi.mocked(logUsage).mock.calls[0][0]).toMatchObject({
				error_kind: "no_provider_key",
				key_owner: "custom",
				log_lvl: "ERROR",
			});
		});

		it("logs a refusal itself even when usage is collected", async () => {
			const collected: unknown[] = [];
			vi.mocked(db.languageModels.isModelDisabled).mockResolvedValue(true as never);

			await expect(
				callPromptModel({ ...params(), collectUsage: (d) => collected.push(d) }, []),
			).rejects.toThrow();

			expect(collected).toEqual([]);
			expect(logUsage).toHaveBeenCalledTimes(1);
		});

		it("stamps the key owner on a successful run", async () => {
			vi.mocked(getApiKeyByQuota).mockResolvedValue({
				apiKey: { key: "sk-test" },
				quotaUsed: false,
				keyOwner: KeyOwner.org,
			} as never);

			await runPrompt(params());

			const row = vi.mocked(logUsage).mock.calls[0][0];
			expect(row).toMatchObject({ key_owner: "org", log_lvl: "SUCCESS" });
			expect(row.error_kind).toBeUndefined();
		});

		it("stamps genum on a self-hosted fallback that charges nothing", async () => {
			vi.mocked(getApiKeyByQuota).mockResolvedValue({
				apiKey: { key: "sk-test" },
				quotaUsed: false,
				keyOwner: KeyOwner.genum,
			} as never);

			await runPrompt(params());

			expect(vi.mocked(logUsage).mock.calls[0][0]).toMatchObject({ key_owner: "genum" });
			expect(db.organization.chargeQuota).not.toHaveBeenCalled();
		});

		it("records a custom provider's 404 as provider_error, not a gone model", async () => {
			vi.mocked(db.languageModels.getModelById).mockResolvedValue({
				id: 3,
				name: "my-model",
				vendor: "CUSTOM_OPENAI_COMPATIBLE",
				promptPrice: 1,
				completionPrice: 2,
				apiKeyId: 9,
			} as never);
			vi.mocked(db.providerKeys.getApiKeyById).mockResolvedValue({
				key: "k",
				baseUrl: "http://x",
			} as never);
			vi.mocked(generateOpenAI).mockRejectedValue(
				OpenAI.APIError.generate(
					404,
					{ error: { message: "Not found" } },
					undefined,
					new Headers(),
				),
			);
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

			await expect(runPrompt(params())).rejects.toThrow();

			consoleError.mockRestore();
			expect(vi.mocked(logUsage).mock.calls[0][0]).toMatchObject({
				error_kind: "provider_error",
				key_owner: "custom",
			});
		});

		it("still surfaces the original 400 when logging the refusal fails", async () => {
			vi.mocked(db.languageModels.getModelById).mockResolvedValue(RETIRED_MODEL as never);
			vi.mocked(logUsage).mockRejectedValueOnce(new Error("ch down"));
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
			const unhandled = vi.fn();
			process.on("unhandledRejection", unhandled);

			await expect(runPrompt(params())).rejects.toMatchObject({ statusCode: 400 });
			await new Promise((resolve) => setTimeout(resolve, 10));

			process.off("unhandledRejection", unhandled);
			consoleError.mockRestore();
			expect(logUsage).toHaveBeenCalledTimes(1);
			expect(unhandled).not.toHaveBeenCalled();
		});

		it("classifies a vendor failure", async () => {
			vi.mocked(generateOpenAI).mockRejectedValue(
				OpenAI.APIError.generate(
					401,
					{ error: { code: "invalid_api_key", message: "Incorrect API key provided" } },
					undefined,
					new Headers(),
				),
			);
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

			await expect(runPrompt(params())).rejects.toThrow();

			consoleError.mockRestore();
			expect(vi.mocked(logUsage).mock.calls[0][0]).toMatchObject({
				log_type: "ae",
				error_kind: "provider_auth",
				key_owner: "genum",
			});
		});

		describe("what a production client sees", () => {
			async function answerFor(): Promise<{ statusCode: number; body: unknown }> {
				const error = await runPrompt(params()).then(
					() => {
						throw new Error("expected the run to fail");
					},
					(e: unknown) => e,
				);
				const captured = { statusCode: 0, body: undefined as unknown };
				const res = {
					status(code: number) {
						captured.statusCode = code;
						return this;
					},
					json(payload: unknown) {
						captured.body = payload;
						return this;
					},
				};
				errorHandler(error, {} as Request, res as unknown as Response, () => {});
				return captured;
			}

			beforeEach(() => {
				(env as { NODE_ENV?: string }).NODE_ENV = "production";
				vi.spyOn(console, "error").mockImplementation(() => {});
			});
			afterEach(() => {
				(env as { NODE_ENV?: string }).NODE_ENV = undefined;
				vi.mocked(console.error).mockRestore();
			});

			it("keeps a vendor's own error message, with the same status as before", async () => {
				vi.mocked(generateOpenAI).mockRejectedValue(
					OpenAI.APIError.generate(
						401,
						{ error: { code: "invalid_api_key", message: "Incorrect API key provided" } },
						undefined,
						new Headers(),
					),
				);

				const answer = await answerFor();

				expect(answer.statusCode).toBe(500);
				expect((answer.body as { message: string }).message).toContain(
					"Incorrect API key provided",
				);
			});

			it("hides a failure after the provider answered", async () => {
				vi.mocked(db.organization.chargeQuota).mockRejectedValueOnce(
					new Error('relation "quota" does not exist'),
				);

				const answer = await answerFor();

				expect(answer).toEqual({
					statusCode: 500,
					body: { status: "error", statusCode: 500, message: "Internal Server Error" },
				});
			});
		});
	});

	it("still runs a deprecated model", async () => {
		vi.mocked(db.languageModels.getModelById).mockResolvedValue({
			id: 3,
			name: "gpt-5.1",
			vendor: "OPENAI",
			promptPrice: 1.25,
			completionPrice: 10,
			apiKeyId: null,
		} as never);

		const run = await runPrompt(params());

		expect(run.answer).toBe("the answer");
	});

	// The price a run is charged depends on the prompt length the provider reports, so a
	// regression that priced the wrong token count would otherwise pass unnoticed.
	describe("long-context pricing", () => {
		function useLuna(prompt: number) {
			vi.mocked(db.languageModels.getModelById).mockResolvedValue({
				id: 3,
				name: "gpt-6-luna",
				vendor: "OPENAI",
				promptPrice: 0.1,
				completionPrice: 0.5,
				apiKeyId: null,
			} as never);
			vi.mocked(generateOpenAI).mockResolvedValue(
				completion({
					tokens: {
						prompt,
						completion: 1_000,
						total: prompt + 1_000,
						cacheRead: 0,
						cacheWrite: 0,
						reasoning: 0,
					},
				}) as never,
			);
		}

		it("charges quota at the long-context rate above 272,000 prompt tokens", async () => {
			useLuna(300_000);

			await runPrompt(params());

			expect(db.organization.chargeQuota).toHaveBeenCalledTimes(1);
			const [orgId, charged] = vi.mocked(db.organization.chargeQuota).mock.calls[0];
			expect(orgId).toBe(1);
			// 300_000/1e6 * 0.2 + 1_000/1e6 * 0.75
			expect(charged).toBeCloseTo(0.06075, 8);
		});

		it("charges the base rate at exactly 272,000 prompt tokens", async () => {
			useLuna(272_000);

			await runPrompt(params());

			const [orgId, charged] = vi.mocked(db.organization.chargeQuota).mock.calls[0];
			expect(orgId).toBe(1);
			// 272_000/1e6 * 0.1 + 1_000/1e6 * 0.5
			expect(charged).toBeCloseTo(0.0277, 8);
		});
	});
});

describe("runPrompt quota notice", () => {
	const charge = {
		organizationId: 1,
		previousBalance: 1.2,
		balance: 0.7,
		grantedAmount: 5,
		grantedAt: new Date("2026-12-19T09:00:00.000Z"),
		notifiedLevel: 0,
	};

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(db.organization.getQuotaByOrgId).mockResolvedValue({ id: 1 } as never);
		vi.mocked(db.organization.chargeQuota).mockResolvedValue(charge);
		vi.mocked(db.languageModels.isModelDisabled).mockResolvedValue(false as never);
		vi.mocked(db.languageModels.getModelById).mockResolvedValue({
			id: 3,
			name: "gpt-4o",
			vendor: "OPENAI",
			promptPrice: 1,
			completionPrice: 2,
			apiKeyId: null,
		} as never);
		vi.mocked(db.placeholders.getPlaceholdersByPromptID).mockResolvedValue([] as never);
		vi.mocked(generateOpenAI).mockResolvedValue(completion() as never);
	});

	it("a slow notice does not hold the run", async () => {
		vi.mocked(getApiKeyByQuota).mockResolvedValue({
			apiKey: { key: "sk-test" },
			quotaUsed: true,
			keyOwner: "genum",
		} as never);
		// Typed `void`, but a caller that awaited it would hang here.
		vi.mocked(noticeQuotaInBackground).mockImplementation(
			() => new Promise<never>(() => {}) as never,
		);

		const run = await runPrompt(params());

		expect(run.answer).toBe("the answer");
		expect(noticeQuotaInBackground).toHaveBeenCalledTimes(1);
		expect(noticeQuotaInBackground).toHaveBeenCalledWith(charge);
	});

	it("sends nothing for a run that did not use the quota", async () => {
		vi.mocked(getApiKeyByQuota).mockResolvedValue({
			apiKey: { key: "sk-own" },
			quotaUsed: false,
			keyOwner: "org",
		} as never);

		await runPrompt(params());

		expect(db.organization.chargeQuota).not.toHaveBeenCalled();
		expect(noticeQuotaInBackground).not.toHaveBeenCalled();
	});
});
