import { describe, it, expect, vi, beforeEach } from "vitest";
import { AiVendor } from "@/prisma";
import type { Database } from "@/database/db";
import { migrateRetiredModelPrompts } from "./retired-models";

const model = (id: number, name: string, apiKeyId: number | null = null) => ({
	id,
	name,
	vendor: AiVendor.OPENAI,
	apiKeyId,
	parametersConfig: null,
});

const MODELS = [
	model(1, "gpt-5-mini"), // retired -> gpt-6-luna
	model(2, "gpt-6-luna"),
	model(3, "gpt-5"), // retired -> gpt-6.1-sol
	model(4, "gpt-6.1-sol"),
	model(5, "gpt-5.1"), // deprecated, still runs
	model(6, "gpt-5-mini", 99), // a custom provider's model that only shares the name
];

type Row = { id: number; languageModelId: number; languageModelConfig: object };
type Commit = Row & { value: string; placeholders: null; audit: null };

function makeDb(prompts: Row[], commits: Record<number, Commit | null>) {
	return {
		languageModels: { getModels: vi.fn(async () => MODELS) },
		prompts: {
			getPromptsOnModels: vi.fn(async () => prompts),
			getProductiveCommit: vi.fn(async (id: number) => commits[id] ?? null),
			updatePromptLLMConfig: vi.fn(async () => ({})),
			commitVersionWithModel: vi.fn(async () => ({})),
		},
	};
}

const commit = (languageModelId: number, languageModelConfig: object = {}): Commit => ({
	id: 500,
	languageModelId,
	languageModelConfig,
	value: "committed text",
	placeholders: null,
	audit: null,
});

describe("migrateRetiredModelPrompts", () => {
	beforeEach(() => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	it("moves a mini prompt's draft and productive commit to GPT-6 Luna", async () => {
		const config = { reasoning_effort: "minimal", verbosity: "high" };
		const db = makeDb([{ id: 10, languageModelId: 1, languageModelConfig: config }], {
			10: commit(1, config),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		const draft = db.prompts.updatePromptLLMConfig.mock.calls[0] as unknown[];
		expect(draft[0]).toBe(10);
		expect(draft[1]).toMatchObject({ languageModelId: 2 });
		// GPT-6 Luna takes no verbosity, and no successor has "minimal".
		const draftConfig = (draft[1] as { languageModelConfig: object }).languageModelConfig;
		expect(draftConfig).toMatchObject({ reasoning_effort: "low" });
		expect(draftConfig).not.toHaveProperty("verbosity");

		expect(db.prompts.commitVersionWithModel).toHaveBeenCalledWith(
			10,
			expect.objectContaining({ value: "committed text" }),
			expect.objectContaining({
				languageModelId: 2,
				languageModelConfig: expect.objectContaining({ reasoning_effort: "low" }),
			}),
			"Move to gpt-6-luna: gpt-5-mini was shut down on 2026-12-11",
			7,
		);
	});

	it("moves a flagship to GPT-6.1 Sol", async () => {
		const db = makeDb([{ id: 11, languageModelId: 3, languageModelConfig: {} }], {
			11: commit(3),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(db.prompts.updatePromptLLMConfig).toHaveBeenCalledWith(
			11,
			expect.objectContaining({ languageModelId: 4 }),
		);
		expect(db.prompts.commitVersionWithModel).toHaveBeenCalledWith(
			11,
			expect.anything(),
			expect.objectContaining({ languageModelId: 4 }),
			"Move to gpt-6.1-sol: gpt-5 was shut down on 2026-12-11",
			7,
		);
	});

	// The author moved the draft already but never committed: the API still serves the old model.
	it("moves only the productive commit when the draft is already on a current model", async () => {
		const db = makeDb([{ id: 12, languageModelId: 5, languageModelConfig: {} }], {
			12: commit(1),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(db.prompts.updatePromptLLMConfig).not.toHaveBeenCalled();
		expect(db.prompts.commitVersionWithModel).toHaveBeenCalledTimes(1);
	});

	it("moves only the draft when the productive commit is on a current model", async () => {
		const db = makeDb([{ id: 13, languageModelId: 1, languageModelConfig: {} }], {
			13: commit(5),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(db.prompts.updatePromptLLMConfig).toHaveBeenCalledTimes(1);
		expect(db.prompts.commitVersionWithModel).not.toHaveBeenCalled();
	});

	it("leaves prompts on a deprecated model, which still runs, to their authors", async () => {
		const db = makeDb([{ id: 14, languageModelId: 5, languageModelConfig: {} }], {
			14: commit(5),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(db.prompts.getPromptsOnModels).toHaveBeenCalledWith(
			expect.not.arrayContaining([5, 6]),
		);
		expect(db.prompts.updatePromptLLMConfig).not.toHaveBeenCalled();
		expect(db.prompts.commitVersionWithModel).not.toHaveBeenCalled();
	});

	it("reports what it would move and writes nothing on a dry run", async () => {
		const db = makeDb([{ id: 17, languageModelId: 1, languageModelConfig: {} }], {
			17: commit(3),
		});

		const result = await migrateRetiredModelPrompts(db as unknown as Database, 7, {
			dryRun: true,
		});

		expect(result).toEqual({ drafts: 1, commits: 1 });
		expect(db.prompts.updatePromptLLMConfig).not.toHaveBeenCalled();
		expect(db.prompts.commitVersionWithModel).not.toHaveBeenCalled();
		expect(console.log).toHaveBeenCalledWith(
			expect.stringContaining("draft gpt-5-mini -> gpt-6-luna, productive commit gpt-5 -> gpt-6.1-sol"),
		);
	});

	// The seed runs before core starts; one bad prompt must not keep the instance down.
	it("logs a prompt it cannot move and carries on with the rest", async () => {
		const db = makeDb(
			[
				{ id: 15, languageModelId: 1, languageModelConfig: {} },
				{ id: 16, languageModelId: 1, languageModelConfig: {} },
			],
			{},
		);
		db.prompts.updatePromptLLMConfig.mockRejectedValueOnce(new Error("boom"));

		await expect(migrateRetiredModelPrompts(db as unknown as Database, 7)).resolves.toEqual({ drafts: 1, commits: 0 });

		expect(db.prompts.updatePromptLLMConfig).toHaveBeenCalledTimes(2);
		expect(console.error).toHaveBeenCalledWith(
			expect.stringContaining("prompt 15"),
			expect.any(Error),
		);
	});
});
