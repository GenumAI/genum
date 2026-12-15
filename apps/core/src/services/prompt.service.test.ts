import { describe, it, expect, vi, beforeEach } from "vitest";
import { PromptService, type ProductivePrompt } from "./prompt.service";
import type { Database } from "@/database/db";
import { AiVendor } from "@/prisma";

function makeMockDb() {
	return {
		languageModels: {
			getAvailableModels: vi.fn(),
			getDefaultLanguageModelRow: vi.fn(),
		},
	};
}

const GPT_4O = { id: 5, name: "gpt-4o", vendor: AiVendor.OPENAI, parametersConfig: null };

describe("PromptService.resolvePromptModelOverride", () => {
	let mockDb: ReturnType<typeof makeMockDb>;
	let service: PromptService;

	beforeEach(() => {
		mockDb = makeMockDb();
		service = new PromptService(mockDb as unknown as Database);
	});

	it("returns override: null when neither field is given (today's exact default path)", async () => {
		const result = await service.resolvePromptModelOverride(1, {});

		expect(result).toEqual({ ok: true, override: null });
		expect(mockDb.languageModels.getAvailableModels).not.toHaveBeenCalled();
		expect(mockDb.languageModels.getDefaultLanguageModelRow).not.toHaveBeenCalled();
	});

	it("returns a 400-shaped error for an unknown model name", async () => {
		mockDb.languageModels.getAvailableModels.mockResolvedValue([GPT_4O]);

		const result = await service.resolvePromptModelOverride(1, {
			languageModelName: "not-a-real-model",
		});

		expect(result).toEqual({ ok: false, error: "Unknown model: not-a-real-model" });
	});

	it("resolves by name (scoped to the org's available models) and sanitizes the given config against it", async () => {
		mockDb.languageModels.getAvailableModels.mockResolvedValue([GPT_4O]);

		const result = await service.resolvePromptModelOverride(1, {
			languageModelName: "gpt-4o",
			languageModelConfig: {
				response_format: "json_schema",
				json_schema: '{"name":"x"}',
				temperature: 99, // out of range [0,2] -> clamped to the model's default (1)
				max_tokens: 100,
			},
		});

		expect(mockDb.languageModels.getAvailableModels).toHaveBeenCalledWith(1);
		expect(result).toEqual({
			ok: true,
			override: {
				languageModelId: 5,
				languageModelConfig: {
					response_format: "json_schema",
					json_schema: '{"name":"x"}',
					temperature: 1,
					max_tokens: 100,
					tools: [],
				},
			},
		});
	});

	it("uses the resolved model's own defaults when only languageModelName is given", async () => {
		mockDb.languageModels.getAvailableModels.mockResolvedValue([GPT_4O]);

		const result = await service.resolvePromptModelOverride(1, {
			languageModelName: "gpt-4o",
		});

		expect(result).toEqual({
			ok: true,
			override: {
				languageModelId: 5,
				languageModelConfig: {
					temperature: 1,
					max_tokens: 16384,
					response_format: "text",
					tools: [],
				},
			},
		});
	});

	it("sanitizes a config-only request against the instance default model, without listing the org's models", async () => {
		mockDb.languageModels.getDefaultLanguageModelRow.mockResolvedValue(GPT_4O);

		const result = await service.resolvePromptModelOverride(1, {
			languageModelConfig: { response_format: "json_object" },
		});

		expect(mockDb.languageModels.getAvailableModels).not.toHaveBeenCalled();
		expect(mockDb.languageModels.getDefaultLanguageModelRow).toHaveBeenCalledOnce();
		expect(result).toEqual({
			ok: true,
			override: {
				languageModelId: 5,
				languageModelConfig: {
					response_format: "json_object",
					temperature: 1,
					max_tokens: 16384,
					tools: [],
				},
			},
		});
	});
});

const db = {
	prompts: { getProductiveCommit: vi.fn() },
} as never;

describe("getPromptWithProductiveCommit", () => {
	let service: PromptService;

	beforeEach(() => {
		vi.clearAllMocks();
		service = new PromptService(db);
	});

	it("takes the definitions from the same commit as the text", async () => {
		vi.mocked((db as never as { prompts: { getProductiveCommit: ReturnType<typeof vi.fn> } })
			.prompts.getProductiveCommit).mockResolvedValue({
			value: "committed text {{k}}",
			languageModelConfig: {},
			languageModelId: 2,
			placeholders: [{ key: "k", values: [{ name: "v", content: "c", isDefault: true }] }],
		} as never);

		const result = await service.getPromptWithProductiveCommit({
			id: 1,
			value: "live text",
			languageModelConfig: {},
			languageModelId: 1,
		} as unknown as ProductivePrompt);

		expect(result?.value).toBe("committed text {{k}}");
		expect(result?.placeholderDefinitions).toEqual([
			{ key: "k", values: [{ name: "v", content: "c", isDefault: true }] },
		]);
	});

	it("gives a pre-feature commit no definitions rather than the live ones", async () => {
		vi.mocked((db as never as { prompts: { getProductiveCommit: ReturnType<typeof vi.fn> } })
			.prompts.getProductiveCommit).mockResolvedValue({
			value: "old text",
			languageModelConfig: {},
			languageModelId: 2,
			placeholders: null,
		} as never);

		const result = await service.getPromptWithProductiveCommit({
			id: 1,
		} as unknown as ProductivePrompt);

		expect(result?.placeholderDefinitions).toEqual([]);
	});

	// AMENDMENT (task-5): with no productive commit and requireCommit unset, the
	// live prompt is returned untouched. Returning `placeholderDefinitions: []`
	// here would be WRONG: run.ts treats an empty array as "use these definitions"
	// (an empty array is truthy), so it would never fall through to the live
	// placeholder tables and every {{hole}} would silently render as itself on
	// real runs. Do not "fix" this by adding a `[]` default.
	it("gives a live (uncommitted) prompt no placeholderDefinitions field at all, so the runner falls through to live tables", async () => {
		vi.mocked((db as never as { prompts: { getProductiveCommit: ReturnType<typeof vi.fn> } })
			.prompts.getProductiveCommit).mockResolvedValue(null as never);

		const result = await service.getPromptWithProductiveCommit({
			id: 1,
			value: "live text",
			languageModelConfig: {},
			languageModelId: 1,
		} as unknown as ProductivePrompt);

		expect(result).not.toBeNull();
		expect(result?.placeholderDefinitions).toBeUndefined();
	});

	it("names the version the text came from", async () => {
		// Without this, nothing in the response identifies the returned text. The prompt
		// row is mutable, so an external caller recording "I ran prompt 1" records
		// something that cannot be resolved back to what it actually ran.
		vi.mocked((db as never as { prompts: { getProductiveCommit: ReturnType<typeof vi.fn> } })
			.prompts.getProductiveCommit).mockResolvedValue({
			value: "committed text",
			languageModelConfig: {},
			languageModelId: 2,
			commitHash: "abc123",
			placeholders: null,
		} as never);

		const result = await service.getPromptWithProductiveCommit({
			id: 1,
		} as unknown as ProductivePrompt);

		expect(result?.commitHash).toBe("abc123");
	});

	it("takes the model from the same commit as the text, not from the live row", async () => {
		// The prompt's model can be changed in the editor after the commit was cut. Taking
		// `languageModelId` from the commit and the joined object from the live row made
		// the two disagree inside one response.
		vi.mocked((db as never as { prompts: { getProductiveCommit: ReturnType<typeof vi.fn> } })
			.prompts.getProductiveCommit).mockResolvedValue({
			value: "committed text",
			languageModelConfig: {},
			languageModelId: 2,
			languageModel: { id: 2, name: "committed-model" },
			commitHash: "abc123",
			placeholders: null,
		} as never);

		const result = await service.getPromptWithProductiveCommit({
			id: 1,
			languageModelId: 1,
			languageModel: { id: 1, name: "live-model" },
		} as unknown as ProductivePrompt);

		expect(result?.languageModelId).toBe(2);
		expect(result?.languageModel).toEqual({ id: 2, name: "committed-model" });
	});

	it("gives an uncommitted prompt no commitHash", async () => {
		// Absent means "this is the draft". A hash invented here would name a version that
		// does not exist, which is worse than saying nothing.
		vi.mocked((db as never as { prompts: { getProductiveCommit: ReturnType<typeof vi.fn> } })
			.prompts.getProductiveCommit).mockResolvedValue(null as never);

		const result = await service.getPromptWithProductiveCommit({
			id: 1,
		} as unknown as ProductivePrompt);

		expect(result?.commitHash).toBeUndefined();
	});
});

describe("PromptService.getModelsForOrganization", () => {
	it("attaches the registry's cache prices, and null for a custom model", async () => {
		const mockDb = makeMockDb();
		const custom = {
			id: 9,
			name: "my-model",
			vendor: AiVendor.CUSTOM_OPENAI_COMPATIBLE,
			parametersConfig: null,
		};
		mockDb.languageModels.getAvailableModels.mockResolvedValue([GPT_4O, custom]);
		const service = new PromptService(mockDb as unknown as Database);

		const models = await service.getModelsForOrganization(1);

		expect(models).toEqual([
			{
				...GPT_4O,
				cacheReadPrice: 1.25,
				cacheWritePrice: null,
				lifecycle: {
					status: "deprecated",
					retiresOn: "2027-01-14",
					replacement: "gpt-6.1-terra",
					replacementDisplayName: "GPT-6.1 Terra",
				},
			},
			{ ...custom, cacheReadPrice: null, cacheWritePrice: null, lifecycle: null },
		]);
	});

	// Still listed: the playground shows a prompt's own retired model, unselectable, so the user
	// sees what it is on and what to move it to.
	it("lists a retired model with its lifecycle", async () => {
		const mockDb = makeMockDb();
		const retired = {
			id: 6,
			name: "claude-sonnet-4-0",
			vendor: AiVendor.ANTHROPIC,
			parametersConfig: null,
		};
		mockDb.languageModels.getAvailableModels.mockResolvedValue([retired]);
		const service = new PromptService(mockDb as unknown as Database);

		const [model] = await service.getModelsForOrganization(1);

		expect(model.lifecycle).toEqual({
			status: "retired",
			retiredOn: "2026-06-15",
			replacement: "claude-sonnet-4-6",
			replacementDisplayName: "Claude Sonnet 4.6",
		});
	});
});

describe("PromptService.resolvePromptModelOverride on a retired model", () => {
	it("refuses to create a prompt on it", async () => {
		const mockDb = makeMockDb();
		mockDb.languageModels.getAvailableModels.mockResolvedValue([
			{ id: 6, name: "claude-sonnet-4-0", vendor: AiVendor.ANTHROPIC, parametersConfig: null },
		]);
		const service = new PromptService(mockDb as unknown as Database);

		const result = await service.resolvePromptModelOverride(1, {
			languageModelName: "claude-sonnet-4-0",
		});

		expect(result).toEqual({
			ok: false,
			error: expect.stringContaining("Claude Sonnet 4.0 was shut down by Anthropic"),
		});
	});
});
