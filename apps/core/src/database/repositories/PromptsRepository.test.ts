import { describe, it, expect, vi, beforeEach } from "vitest";
import { PromptsRepository } from "./PromptsRepository";
import type { SystemRepository } from "./SystemRepository";
import { LanguageModelsRepository } from "./LanguageModelsRepository";
import { AiVendor, Prisma, type PrismaClient } from "@/prisma";

function makeMockPrisma() {
	return {
		languageModel: {
			findUnique: vi.fn(),
			findFirst: vi.fn(),
		},
		prompt: {
			create: vi.fn(),
		},
	};
}

const DEFAULT_MODEL_ROW = {
	id: 57,
	name: "gpt-6.1-terra",
	vendor: AiVendor.OPENAI,
	parametersConfig: null,
};

describe("PromptsRepository.newProjectPrompt", () => {
	let mockPrisma: ReturnType<typeof makeMockPrisma>;
	let repo: PromptsRepository;

	beforeEach(() => {
		mockPrisma = makeMockPrisma();
		repo = new PromptsRepository(
			mockPrisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			new LanguageModelsRepository(mockPrisma as unknown as PrismaClient),
		);
	});

	it("falls back to the default language model when no override is given (unchanged historical behavior)", async () => {
		mockPrisma.languageModel.findFirst.mockResolvedValue(DEFAULT_MODEL_ROW);
		mockPrisma.prompt.create.mockResolvedValue({ id: 99 });

		await repo.newProjectPrompt(10, { name: "n", value: "v" }, 5);

		expect(mockPrisma.prompt.create).toHaveBeenCalledWith({
			data: {
				name: "n",
				value: "v",
				languageModelConfig: {
					reasoning_effort: "medium",
					response_format: "text",
					tools: [],
				},
				languageModel: { connect: { id: 57 } },
				project: { connect: { id: 10 } },
				branches: { create: { name: "master" } },
			},
		});
	});

	it("persists an explicit override without touching the default-model lookup", async () => {
		mockPrisma.prompt.create.mockResolvedValue({ id: 100 });

		await repo.newProjectPrompt(
			10,
			{ name: "n", value: "v" },
			5,
			{ languageModelId: 42, languageModelConfig: { response_format: "json_object" } },
		);

		expect(mockPrisma.languageModel.findUnique).not.toHaveBeenCalled();
		expect(mockPrisma.languageModel.findFirst).not.toHaveBeenCalled();
		expect(mockPrisma.prompt.create).toHaveBeenCalledWith({
			data: {
				name: "n",
				value: "v",
				languageModelConfig: { response_format: "json_object" },
				languageModel: { connect: { id: 42 } },
				project: { connect: { id: 10 } },
				branches: { create: { name: "master" } },
			},
		});
	});
});

describe("PromptsRepository.rollbackPrompt", () => {
	function makeTxPrisma() {
		const tx = {
			audit: { update: vi.fn().mockResolvedValue({}) },
			prompt: { update: vi.fn().mockResolvedValue({ id: 12 }) },
		};
		const prisma = {
			audit: { update: vi.fn().mockResolvedValue({}) },
			prompt: { update: vi.fn().mockResolvedValue({ id: 12 }) },
			$transaction: vi.fn(async (cb: (c: typeof tx) => unknown) => cb(tx)),
		};
		return { prisma, tx };
	}

	const VERSION = {
		value: "restored",
		languageModelConfig: { temperature: 1 },
		languageModelId: 3,
		audit: { a: 1 },
	};

	it("applies the audit and prompt writes atomically", async () => {
		// Previously these were two independent statements: a crash between them left
		// the prompt rolled back while the audit still held the newer data.
		const { prisma, tx } = makeTxPrisma();
		const repo = new PromptsRepository(
			prisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			{} as unknown as LanguageModelsRepository,
		);

		await repo.rollbackPrompt(12, VERSION as never, true);

		expect(prisma.$transaction).toHaveBeenCalledTimes(1);
		expect(tx.audit.update).toHaveBeenCalledTimes(1);
		expect(tx.prompt.update).toHaveBeenCalledTimes(1);
		// Nothing may be written outside the transaction.
		expect(prisma.audit.update).not.toHaveBeenCalled();
		expect(prisma.prompt.update).not.toHaveBeenCalled();
	});

	it("still runs inside a transaction when there is no audit to restore", async () => {
		const { prisma, tx } = makeTxPrisma();
		const repo = new PromptsRepository(
			prisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			{} as unknown as LanguageModelsRepository,
		);

		await repo.rollbackPrompt(12, VERSION as never, false);

		expect(prisma.$transaction).toHaveBeenCalledTimes(1);
		expect(tx.audit.update).not.toHaveBeenCalled();
		expect(tx.prompt.update).toHaveBeenCalledTimes(1);
	});
});

describe("PromptsRepository.commit", () => {
	function makeCommitPrisma() {
		return {
			branch: { findFirst: vi.fn().mockResolvedValue({ id: 1 }) },
			prompt: {
				findUnique: vi.fn().mockResolvedValue({
					id: 5,
					value: "text",
					languageModelId: 3,
					languageModelConfig: {},
					audit: null,
				}),
			},
			promptVersion: {
				count: vi.fn().mockResolvedValue(0),
				create: vi.fn().mockResolvedValue({ id: 99 }),
			},
			placeholder: {
				findMany: vi.fn().mockResolvedValue([
					{
						id: 1,
						key: "live_key",
						values: [{ id: 1, name: "n", content: "live content", isDefault: false }],
					},
				]),
			},
		};
	}

	it("snapshots the live placeholder tables when no override is given", async () => {
		const prisma = makeCommitPrisma();
		const repo = new PromptsRepository(
			prisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			{} as unknown as LanguageModelsRepository,
		);

		await repo.commit(5, "msg", 1);

		expect(prisma.placeholder.findMany).toHaveBeenCalledTimes(1);
		const data = prisma.promptVersion.create.mock.calls[0][0].data;
		expect(data.placeholders).toEqual([
			{ key: "live_key", values: [{ name: "n", content: "live content", isDefault: false }] },
		]);
	});

	// C2: rollback must reproduce the old commit exactly -- text and definitions
	// from the SAME version -- not pair old text with today's live definitions.
	it("carries the restored version's own snapshot forward instead of the live tables", async () => {
		const prisma = makeCommitPrisma();
		const repo = new PromptsRepository(
			prisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			{} as unknown as LanguageModelsRepository,
		);

		const restoredSnapshot = [
			{
				key: "admin_role",
				values: [
					{ name: "on", content: "act as admin", isDefault: false },
					{ name: "off", content: "", isDefault: true },
				],
			},
		];

		await repo.commit(5, "Rollback to abcd1234", 1, restoredSnapshot);

		expect(prisma.placeholder.findMany).not.toHaveBeenCalled();
		const data = prisma.promptVersion.create.mock.calls[0][0].data;
		expect(data.placeholders).toEqual(restoredSnapshot);
	});

	it("stores JSON null when the restored version had no snapshot", async () => {
		const prisma = makeCommitPrisma();
		const repo = new PromptsRepository(
			prisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			{} as unknown as LanguageModelsRepository,
		);

		await repo.commit(5, "Rollback to abcd1234", 1, null);

		expect(prisma.placeholder.findMany).not.toHaveBeenCalled();
		const data = prisma.promptVersion.create.mock.calls[0][0].data;
		expect(data.placeholders).toBe(Prisma.JsonNull);
	});
});

describe("PromptsRepository.commitVersionWithModel", () => {
	// Moving a prompt off a shut-down model must not publish draft edits nobody committed.
	it("copies the source commit with only the model changed, never reading the draft", async () => {
		const prisma = {
			branch: { findFirst: vi.fn(async () => ({ id: 3 })) },
			promptVersion: { count: vi.fn(async () => 4), create: vi.fn(async () => ({})) },
			prompt: { findUnique: vi.fn(), findFirst: vi.fn() },
		};
		const repo = new PromptsRepository(
			prisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			new LanguageModelsRepository(prisma as unknown as PrismaClient),
		);
		await repo.commitVersionWithModel(
			10,
			{
				value: "committed text",
				placeholders: null,
				audit: { rate: 90 },
				languageModelId: 1,
			} as never,
			{ languageModelId: 2, languageModelConfig: { reasoning_effort: "low" } },
			"Move to gpt-6-luna: gpt-5-mini was shut down on 2026-12-11",
			7,
		);

		expect(prisma.prompt.findUnique).not.toHaveBeenCalled();
		expect(prisma.prompt.findFirst).not.toHaveBeenCalled();
		expect(prisma.promptVersion.create).toHaveBeenCalledWith({
			data: expect.objectContaining({
				branch: { connect: { id: 3 } },
				value: "committed text",
				languageModel: { connect: { id: 2 } },
				languageModelConfig: { reasoning_effort: "low" },
				placeholders: Prisma.JsonNull,
				audit: { rate: 90 },
				author: { connect: { id: 7 } },
				commitHash: expect.stringMatching(/^[0-9a-f]{64}$/),
			}),
		});
	});
});

describe("PromptsRepository.movePromptOffModel", () => {
	function setup(draftModel: number, commitModel: number) {
		const order: string[] = [];
		const tx = {
			$executeRaw: vi.fn<(sql: TemplateStringsArray, ...values: unknown[]) => Promise<void>>(
				async () => {
					order.push("lock");
				},
			),
			prompt: {
				updateMany: vi.fn(
					async ({ where }: { where: { id: number; languageModelId: number } }) => {
						// Postgres matches the row only while it is still on the source model.
						if (where.languageModelId !== draftModel) return { count: 0 };
						order.push("draft");
						return { count: 1 };
					},
				),
			},
			branch: { findFirst: vi.fn(async () => ({ id: 3 })) },
			promptVersion: {
				findFirst: vi.fn(async () => ({
					id: 9,
					value: "text",
					placeholders: null,
					audit: null,
					languageModelId: commitModel,
				})),
				count: vi.fn(async () => 2),
				create: vi.fn(async () => {
					order.push("commit");
					return {};
				}),
			},
		};
		const prisma = { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) };
		const repo = new PromptsRepository(
			prisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			new LanguageModelsRepository(prisma as unknown as PrismaClient),
		);
		return { tx, repo, order };
	}
	const move = {
		draft: { languageModelId: 2, languageModelConfig: { a: 1 } },
		commit: {
			model: { languageModelId: 2, languageModelConfig: { a: 1 } },
			message: "Move",
			authorId: 7,
		},
	};

	it("moves draft and commit inside one transaction", async () => {
		const { tx, repo, order } = setup(1, 1);
		const res = await repo.movePromptOffModel(10, 1, move);
		expect(res).toEqual({ draft: true, commit: true });
		expect(order).toEqual(["lock", "draft", "commit"]);
		// A tagged template: its string parts first, then each interpolated value.
		const [sql, ...values] = tx.$executeRaw.mock.calls[0];
		expect(sql.join("?")).toBe(
			"SELECT pg_advisory_xact_lock(hashtext('retired-model-move'), ?)",
		);
		expect(values).toEqual([10]);
		expect(tx.prompt.updateMany).toHaveBeenCalledWith({
			where: { id: 10, languageModelId: 1 },
			data: { languageModelId: 2, languageModelConfig: { a: 1 } },
		});
		expect(tx.promptVersion.create).toHaveBeenCalledTimes(1);
	});

	it("skips a draft or commit that already moved", async () => {
		const { tx, repo, order } = setup(2, 2);
		const res = await repo.movePromptOffModel(10, 1, move);
		expect(res).toEqual({ draft: false, commit: false });
		expect(order).toEqual(["lock"]);
		expect(tx.promptVersion.create).not.toHaveBeenCalled();
	});
});

describe("PromptsRepository.getPromptsByIds", () => {
	const make = () => {
		const prisma = { prompt: { findMany: vi.fn().mockResolvedValue([]) } };
		const repo = new PromptsRepository(
			prisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			{} as unknown as LanguageModelsRepository,
		);
		return { prisma, repo };
	};

	it("makes no query for no ids", async () => {
		const { prisma, repo } = make();
		expect(await repo.getPromptsByIds([])).toEqual([]);
		expect(prisma.prompt.findMany).not.toHaveBeenCalled();
	});

	it("reads only id, name and projectId", async () => {
		const { prisma, repo } = make();
		const rows = [{ id: 3, name: "a", projectId: 1 }];
		prisma.prompt.findMany.mockResolvedValue(rows);
		expect(await repo.getPromptsByIds([3, 9])).toBe(rows);
		expect(prisma.prompt.findMany).toHaveBeenCalledWith({
			where: { id: { in: [3, 9] } },
			select: { id: true, name: true, projectId: true },
		});
	});
});
