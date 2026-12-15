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
	promptPrice: 0.1,
	completionPrice: 0.4,
});

const MODELS = [
	model(1, "gpt-5-mini"), // retired -> gpt-6.1-terra
	model(2, "gpt-6.1-terra"),
	model(3, "gpt-5"), // retired -> gpt-6.2-sol
	model(4, "gpt-6.2-sol"),
	model(5, "gpt-5.1"), // deprecated, still runs
	model(6, "gpt-5-mini", 99), // a custom provider's model that only shares the name
	model(7, "gpt-4.1-nano"), // retired -> gpt-5.6-luna
	model(8, "gpt-5-pro"), // retired -> gpt-6.2-sol
	model(9, "gpt-5.6-luna"),
];

type Row = {
	id: number;
	languageModelId: number;
	languageModelConfig: object;
	name?: string;
	projectId?: number;
	project?: { organizationId: number };
};
type Commit = Row & { value: string; placeholders: null; audit: null };

function makeDb(prompts: Row[], commits: Record<number, Commit | null>) {
	return {
		languageModels: {
			getModels: vi.fn(async () => MODELS),
			isModelAvailableForOrg: vi.fn(async (_orgId: number, _modelId: number) => true),
		},
		testcases: {
			countByStatusForPrompt: vi.fn(async (_id: number) => [] as { _count: number }[]),
		},
		prompts: {
			getPromptsOnModels: vi.fn(async () =>
				prompts.map((p) => ({
					name: "p",
					projectId: 1,
					project: { organizationId: 1 },
					...p,
				})),
			),
			getProductiveCommit: vi.fn(async (id: number) => commits[id] ?? null),
			movePromptOffModel: vi.fn(
				async (
					_id: number,
					_from: number,
					move: { draft?: unknown; commit?: unknown },
				) => ({ draft: !!move.draft, commit: !!move.commit }),
			),
		},
	};
}

type Move = {
	draft?: {
		languageModelId: number;
		languageModelConfig: Record<string, unknown>;
		changes: string[];
	};
	commit?: {
		model: { languageModelId: number; languageModelConfig: Record<string, unknown> };
		message: string;
		authorId: number;
		changes: string[];
	};
	record: {
		organizationId: number;
		vendor: string;
		fromModel: string;
		toModel: string;
		retiredOn: string;
	};
};
const moveCalls = (db: ReturnType<typeof makeDb>) =>
	db.prompts.movePromptOffModel.mock.calls as unknown as [number, number, Move][];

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
		vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	it("moves a mini prompt's draft and productive commit to GPT-6.1 Terra", async () => {
		const config = { reasoning_effort: "minimal", verbosity: "high" };
		const db = makeDb([{ id: 10, languageModelId: 1, languageModelConfig: config }], {
			10: commit(1, config),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(moveCalls(db)).toHaveLength(1);
		const [id, from, move] = moveCalls(db)[0];
		expect(id).toBe(10);
		expect(from).toBe(1);
		expect(move.draft).toMatchObject({ languageModelId: 2 });
		// GPT-6.1 Terra takes no verbosity, and no successor has "minimal".
		expect(move.draft?.languageModelConfig).toMatchObject({ reasoning_effort: "low" });
		expect(move.draft?.languageModelConfig).not.toHaveProperty("verbosity");
		expect(move.commit).toEqual({
			model: expect.objectContaining({
				languageModelId: 2,
				languageModelConfig: expect.objectContaining({ reasoning_effort: "low" }),
			}),
			message: "Move to gpt-6.1-terra: gpt-5-mini was shut down on 2026-12-11",
			authorId: 7,
			changes: [
				"reasoning_effort: minimal → low",
				"response_format: — → text",
				"tools: — → []",
				"verbosity: high → (dropped)",
			],
		});
		// What the organization notice will announce: the formatChange lines, per target.
		expect(move.draft?.changes).toEqual([
			"reasoning_effort: minimal → low",
			"response_format: — → text",
			"tools: — → []",
			"verbosity: high → (dropped)",
		]);
		expect(move.record).toEqual({
			organizationId: 1,
			vendor: AiVendor.OPENAI,
			fromModel: "gpt-5-mini",
			toModel: "gpt-6.1-terra",
			retiredOn: "2026-12-11",
		});
	});

	it("moves a flagship to GPT-6.2 Sol", async () => {
		const db = makeDb([{ id: 11, languageModelId: 3, languageModelConfig: {} }], {
			11: commit(3),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(moveCalls(db)[0][0]).toBe(11);
		expect(moveCalls(db)[0][2].draft).toMatchObject({ languageModelId: 4 });
		expect(moveCalls(db)[0][2].commit).toMatchObject({
			model: expect.objectContaining({ languageModelId: 4 }),
			message: "Move to gpt-6.2-sol: gpt-5 was shut down on 2026-12-11",
			authorId: 7,
		});
	});

	// The author moved the draft already but never committed: the API still serves the old model.
	it("moves only the productive commit when the draft is already on a current model", async () => {
		const db = makeDb([{ id: 12, languageModelId: 5, languageModelConfig: {} }], {
			12: commit(1),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(moveCalls(db)).toHaveLength(1);
		expect(moveCalls(db)[0][2].draft).toBeUndefined();
		expect(moveCalls(db)[0][2].commit).toBeDefined();
	});

	it("moves only the draft when the productive commit is on a current model", async () => {
		const db = makeDb([{ id: 13, languageModelId: 1, languageModelConfig: {} }], {
			13: commit(5),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(moveCalls(db)).toHaveLength(1);
		expect(moveCalls(db)[0][2].draft).toBeDefined();
		expect(moveCalls(db)[0][2].commit).toBeUndefined();
	});

	it("leaves prompts on a deprecated model, which still runs, to their authors", async () => {
		const db = makeDb([{ id: 14, languageModelId: 5, languageModelConfig: {} }], {
			14: commit(5),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(db.prompts.getPromptsOnModels).toHaveBeenCalledWith(
			expect.not.arrayContaining([5, 6]),
		);
		expect(db.prompts.movePromptOffModel).not.toHaveBeenCalled();
	});

	it("reports what it would move and writes nothing on a dry run", async () => {
		const db = makeDb([{ id: 17, languageModelId: 1, languageModelConfig: {} }], {
			17: commit(3),
		});

		const result = await migrateRetiredModelPrompts(db as unknown as Database, 7, {
			dryRun: true,
		});

		expect(result).toEqual({ drafts: 1, commits: 1, skipped: 0 });
		// Draft and commit are on different retired models, so each is a call of its own.
		expect(db.prompts.movePromptOffModel).not.toHaveBeenCalled();
		expect(console.log).toHaveBeenCalledWith(
			expect.stringContaining("draft gpt-5-mini -> gpt-6.1-terra, productive commit gpt-5 -> gpt-6.2-sol"),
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
		db.prompts.movePromptOffModel.mockRejectedValueOnce(new Error("boom"));

		await expect(migrateRetiredModelPrompts(db as unknown as Database, 7)).resolves.toEqual({
			drafts: 1,
			commits: 0,
			skipped: 0,
		});

		expect(db.prompts.movePromptOffModel).toHaveBeenCalledTimes(2);
		expect(console.error).toHaveBeenCalledWith(
			expect.stringContaining("prompt 15"),
			expect.any(Error),
		);
	});

	it("drops the temperature and an output cap the target does not declare, and starts reasoning at none", async () => {
		const config = { max_tokens: 100000, temperature: 0.2 };
		const db = makeDb([{ id: 20, languageModelId: 7, languageModelConfig: config }], {});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		const sent = moveCalls(db)[0][2].draft?.languageModelConfig;
		expect(sent).not.toHaveProperty("temperature");
		expect(sent).toMatchObject({ reasoning_effort: "none" });
		// GPT-5.6 Luna declares no output cap: nothing is injected in its place.
		expect(sent).not.toHaveProperty("max_tokens");
	});

	it("does not move a prompt onto a model its organization disabled", async () => {
		const db = makeDb(
			[
				{
					id: 21,
					name: "Summarize",
					projectId: 3,
					project: { organizationId: 9 },
					languageModelId: 1,
					languageModelConfig: {},
				},
			],
			{ 21: commit(1) },
		);
		db.languageModels.isModelAvailableForOrg.mockResolvedValue(false);

		const result = await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(db.prompts.movePromptOffModel).not.toHaveBeenCalled();
		expect(result).toEqual({ drafts: 0, commits: 0, skipped: 1 });
		expect(db.languageModels.isModelAvailableForOrg).toHaveBeenCalledWith(9, 2);
		expect(console.log).toHaveBeenCalledWith(
			'  prompt 21 "Summarize" (project 3): NOT moved — gpt-6.1-terra is disabled for organization 9',
		);
	});

	it("prints each setting change and the price change on a dry run", async () => {
		const db = makeDb(
			[{ id: 22, languageModelId: 7, languageModelConfig: { temperature: 0.2 } }],
			{},
		);
		db.testcases.countByStatusForPrompt.mockResolvedValue([{ _count: 2 }, { _count: 1 }]);

		await migrateRetiredModelPrompts(db as unknown as Database, 7, { dryRun: true });

		const lines = (console.log as unknown as { mock: { calls: string[][] } }).mock.calls.map(
			(c) => c[0],
		);
		expect(lines).toContainEqual(expect.stringContaining("temperature: 0.2 → (dropped)"));
		expect(lines).toContainEqual(expect.stringContaining("price per 1M: in $0.10 → $0.10"));
		expect(lines).toContainEqual(
			expect.stringContaining("3 testcases may need new expected outputs"),
		);
		expect(db.prompts.movePromptOffModel).not.toHaveBeenCalled();
	});

	it("prints settings unchanged when nothing changes", async () => {
		const db = makeDb(
			[
				{
					id: 23,
					languageModelId: 1,
					languageModelConfig: { reasoning_effort: "low", response_format: "text", tools: [] },
				},
			],
			{},
		);

		await migrateRetiredModelPrompts(db as unknown as Database, 7, { dryRun: true });

		expect(console.log).toHaveBeenCalledWith(expect.stringContaining("settings unchanged"));
	});

	// GPT-5 pro only ever reasoned at high effort; a move must not start it at Sol's lowest.
	it("gpt-5-pro → gpt-6.2-sol keeps reasoning high", async () => {
		const db = makeDb(
			[{ id: 30, languageModelId: 8, languageModelConfig: { reasoning_effort: "high" } }],
			{ 30: commit(8, {}) },
		);

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		const [, from, move] = moveCalls(db)[0];
		expect(from).toBe(8);
		expect(move.draft).toMatchObject({
			languageModelId: 4,
			languageModelConfig: expect.objectContaining({ reasoning_effort: "high" }),
		});
		// The commit never stored an effort (GPT-5 pro declared none): it ran at high all the same.
		expect(move.commit?.model).toMatchObject({
			languageModelId: 4,
			languageModelConfig: expect.objectContaining({ reasoning_effort: "high" }),
		});
	});

	it("moves a draft and a commit on different retired models in a call each", async () => {
		const db = makeDb([{ id: 31, languageModelId: 1, languageModelConfig: {} }], {
			31: commit(3),
		});

		const result = await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(result).toEqual({ drafts: 1, commits: 1, skipped: 0 });
		const calls = moveCalls(db);
		expect(calls).toHaveLength(2);
		const byFrom = Object.fromEntries(calls.map(([, from, move]) => [from, move]));
		expect(byFrom[1].draft).toMatchObject({ languageModelId: 2 });
		expect(byFrom[1].commit).toBeUndefined();
		expect(byFrom[3].draft).toBeUndefined();
		expect(byFrom[3].commit).toMatchObject({
			model: expect.objectContaining({ languageModelId: 4 }),
			message: "Move to gpt-6.2-sol: gpt-5 was shut down on 2026-12-11",
		});
	});

	it("asks once whether a target is enabled when draft and commit share it", async () => {
		// Draft on gpt-5 and commit on gpt-5-pro both move to gpt-6.2-sol.
		const db = makeDb([{ id: 32, languageModelId: 3, languageModelConfig: {} }], {
			32: commit(8),
		});

		await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(db.languageModels.isModelAvailableForOrg).toHaveBeenCalledTimes(1);
		expect(db.languageModels.isModelAvailableForOrg).toHaveBeenCalledWith(1, 4);
		expect(moveCalls(db)).toHaveLength(2);
	});

	// The testcase count is only a hint printed after the write: failing it must not report the
	// prompt as unmoved, nor leave it out of the totals.
	it("counts a moved prompt even when its testcases cannot be counted", async () => {
		const db = makeDb([{ id: 33, languageModelId: 1, languageModelConfig: {} }], {
			33: commit(1),
		});
		db.testcases.countByStatusForPrompt.mockRejectedValue(new Error("boom"));

		const result = await migrateRetiredModelPrompts(db as unknown as Database, 7);

		expect(result).toEqual({ drafts: 1, commits: 1, skipped: 0 });
		expect(console.error).not.toHaveBeenCalledWith(
			expect.stringContaining("prompt 33"),
			expect.anything(),
		);
		expect(console.log).toHaveBeenCalledWith(
			expect.stringContaining("Moved off shut-down models: 1 prompt drafts, 1 productive commits"),
		);
	});
});
