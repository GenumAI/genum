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
			retiredModelMove: {
				upsert: vi.fn(async ({ create }: { create: { target: string } }) => {
					order.push(`record:${create.target}`);
					return {};
				}),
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
	const record = {
		organizationId: 4,
		vendor: "OPENAI",
		fromModel: "gpt-a",
		toModel: "gpt-b",
		retiredOn: "2026-12-11",
	};
	const move = {
		draft: {
			languageModelId: 2,
			languageModelConfig: { a: 1 },
			changes: ["temperature: 0.2 → (dropped)"],
		},
		commit: {
			model: { languageModelId: 2, languageModelConfig: { a: 1 } },
			message: "Move",
			authorId: 7,
			changes: ["max_tokens: 100000 → 32768"],
		},
		record,
	};

	it("moves draft and commit inside one transaction", async () => {
		const { tx, repo, order } = setup(1, 1);
		const res = await repo.movePromptOffModel(10, 1, move);
		expect(res).toEqual({ draft: true, commit: true });
		expect(order).toEqual(["lock", "draft", "record:draft", "commit", "record:commit"]);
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

	it("records the draft and the commit it moved, in the transaction", async () => {
		const { tx, repo, order } = setup(1, 1);
		await repo.movePromptOffModel(10, 1, move);
		expect(order).toEqual(["lock", "draft", "record:draft", "commit", "record:commit"]);
		const [draftCall, commitCall] = tx.retiredModelMove.upsert.mock.calls.map(
			(c) => c[0] as unknown as Record<string, Record<string, unknown>>,
		);
		expect(draftCall.where).toEqual({
			promptId_fromModel_toModel_target: {
				promptId: 10,
				fromModel: "gpt-a",
				toModel: "gpt-b",
				target: "draft",
			},
		});
		expect(draftCall.create).toEqual({
			organizationId: 4,
			promptId: 10,
			target: "draft",
			vendor: "OPENAI",
			fromModel: "gpt-a",
			toModel: "gpt-b",
			retiredOn: "2026-12-11",
			changes: ["temperature: 0.2 → (dropped)"],
			at: expect.any(Date),
		});
		expect(draftCall.update).toEqual({
			organizationId: 4,
			changes: ["temperature: 0.2 → (dropped)"],
			retiredOn: "2026-12-11",
			at: expect.any(Date),
			notifiedAt: null,
		});
		expect(commitCall.create).toMatchObject({
			target: "commit",
			changes: ["max_tokens: 100000 → 32768"],
		});
	});

	it("records nothing it did not move", async () => {
		const { tx, repo } = setup(2, 2);
		await repo.movePromptOffModel(10, 1, move);
		expect(tx.retiredModelMove.upsert).not.toHaveBeenCalled();
	});

	it("does not leak changes into the prompt write", async () => {
		const { tx, repo } = setup(1, 1);
		await repo.movePromptOffModel(10, 1, move);
		expect(tx.prompt.updateMany.mock.calls[0][0]).toEqual({
			where: { id: 10, languageModelId: 1 },
			data: { languageModelId: 2, languageModelConfig: { a: 1 } },
		});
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

describe("PromptsRepository.getPromptsOnModelsByOrg", () => {
	const make = (
		superset: { id: number; name: string; projectId: number; languageModelId: number }[],
		productive: { languageModelId: number; promptId: number }[],
	) => {
		const prisma = {
			promptVersion: {
				findMany: vi.fn().mockResolvedValue(
					productive.map((v) => ({
						languageModelId: v.languageModelId,
						branch: { promptId: v.promptId },
					})),
				),
			},
		};
		const repo = new PromptsRepository(
			prisma as unknown as PrismaClient,
			{} as unknown as SystemRepository,
			{} as unknown as LanguageModelsRepository,
		);
		const getPromptsOnModels = vi.spyOn(repo, "getPromptsOnModels").mockResolvedValue(
			superset.map((p) => ({
				...p,
				project: { organizationId: 4 },
			})) as unknown as Awaited<ReturnType<PromptsRepository["getPromptsOnModels"]>>,
		);
		return { prisma, repo, getPromptsOnModels };
	};

	it("ignores a non-productive master commit", async () => {
		// An old master commit on 5 put it in the superset; the productive one is on 9.
		const { repo } = make(
			[{ id: 1, name: "p1", projectId: 3, languageModelId: 9 }],
			[{ promptId: 1, languageModelId: 9 }],
		);
		expect(await repo.getPromptsOnModelsByOrg([5])).toEqual([]);
	});

	it("lists draft and commit models", async () => {
		const { repo, prisma } = make(
			[{ id: 2, name: "p2", projectId: 3, languageModelId: 5 }],
			[{ promptId: 2, languageModelId: 6 }],
		);
		expect(await repo.getPromptsOnModelsByOrg([5, 6])).toEqual([
			{ id: 2, name: "p2", projectId: 3, organizationId: 4, modelIds: [5, 6] },
		]);
		expect(prisma.promptVersion.findMany).toHaveBeenCalledWith({
			where: { branch: { name: "master", promptId: { in: [2] } } },
			orderBy: { id: "desc" },
			distinct: ["branchId"],
			select: { languageModelId: true, branch: { select: { promptId: true } } },
		});
	});

	it("dedupes a draft and commit on the same model", async () => {
		const { repo } = make(
			[{ id: 2, name: "p2", projectId: 3, languageModelId: 5 }],
			[{ promptId: 2, languageModelId: 5 }],
		);
		expect((await repo.getPromptsOnModelsByOrg([5]))[0].modelIds).toEqual([5]);
	});

	it("no query for no models", async () => {
		const { repo, prisma, getPromptsOnModels } = make([], []);
		expect(await repo.getPromptsOnModelsByOrg([])).toEqual([]);
		expect(getPromptsOnModels).not.toHaveBeenCalled();
		expect(prisma.promptVersion.findMany).not.toHaveBeenCalled();
	});
});
