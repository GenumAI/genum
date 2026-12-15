import { describe, it, expect, vi, beforeEach } from "vitest";
import { ModelNoticesRepository, noticeKeyId, type NoticeKey } from "./ModelNoticesRepository";
import type { PrismaClient } from "@/prisma";

function makeMockPrisma() {
	const prisma = {
		modelNotice: { findMany: vi.fn(), createMany: vi.fn() },
		retiredModelMove: { findMany: vi.fn(), updateMany: vi.fn() },
		$transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
	};
	prisma.modelNotice.createMany.mockResolvedValue({ count: 0 });
	prisma.retiredModelMove.updateMany.mockResolvedValue({ count: 0 });
	return prisma;
}

describe("ModelNoticesRepository", () => {
	let prisma: ReturnType<typeof makeMockPrisma>;
	let repo: ModelNoticesRepository;
	const at = new Date("2026-12-15T00:00:00.000Z");
	const a: NoticeKey = {
		organizationId: 4,
		vendor: "OPENAI",
		modelName: "gpt-a",
		date: "2026-12-22",
		milestone: 7,
	};
	const b: NoticeKey = { ...a, organizationId: 5, modelName: "gpt-b", milestone: 0 };

	beforeEach(() => {
		prisma = makeMockPrisma();
		repo = new ModelNoticesRepository(prisma as unknown as PrismaClient);
	});

	it("noticeKeyId joins the five key fields", () => {
		expect(noticeKeyId(a)).toBe("4|OPENAI|gpt-a|2026-12-22|7");
	});

	describe("findSent", () => {
		it("makes no query for no keys", async () => {
			expect(await repo.findSent([])).toEqual(new Set());
			expect(prisma.modelNotice.findMany).not.toHaveBeenCalled();
		});

		it("returns only the keys that have a row", async () => {
			// The coarse `in` filters can match rows outside the asked keys; those are dropped.
			prisma.modelNotice.findMany.mockResolvedValue([a, { ...a, milestone: 14 }]);
			const sent = await repo.findSent([a, b]);
			expect(sent).toEqual(new Set([noticeKeyId(a)]));
			expect(prisma.modelNotice.findMany).toHaveBeenCalledWith({
				where: {
					organizationId: { in: [4, 5] },
					modelName: { in: ["gpt-a", "gpt-b"] },
					date: { in: ["2026-12-22"] },
				},
				select: {
					organizationId: true,
					vendor: true,
					modelName: true,
					date: true,
					milestone: true,
				},
			});
		});
	});

	describe("recordDelivered", () => {
		it("writes the notices and marks the moves in one transaction", async () => {
			await repo.recordDelivered([a, b], [1, 2], at);
			expect(prisma.$transaction).toHaveBeenCalledTimes(1);
			expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(2);
			expect(prisma.modelNotice.createMany).toHaveBeenCalledWith({
				data: [a, b],
				skipDuplicates: true,
			});
			expect(prisma.retiredModelMove.updateMany).toHaveBeenCalledWith({
				where: { id: { in: [1, 2] }, notifiedAt: null },
				data: { notifiedAt: at },
			});
		});

		it("skips the move update when there are no moves", async () => {
			await repo.recordDelivered([a], [], at);
			expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(1);
			expect(prisma.retiredModelMove.updateMany).not.toHaveBeenCalled();
		});
	});

	it("dropMoves marks the moves notified alone", async () => {
		await repo.dropMoves([3], at);
		expect(prisma.retiredModelMove.updateMany).toHaveBeenCalledWith({
			where: { id: { in: [3] }, notifiedAt: null },
			data: { notifiedAt: at },
		});
		expect(prisma.$transaction).not.toHaveBeenCalled();
	});

	it("listPendingMoves maps the prompt's name and project", async () => {
		const row = {
			id: 1,
			organizationId: 4,
			promptId: 10,
			target: "draft",
			vendor: "OPENAI",
			fromModel: "gpt-a",
			toModel: "gpt-b",
			retiredOn: "2026-12-11",
			changes: ["temperature: 0.2 → (dropped)"],
			at,
			notifiedAt: null,
			prompt: { name: "p", projectId: 3 },
		};
		prisma.retiredModelMove.findMany.mockResolvedValue([row]);
		expect(await repo.listPendingMoves()).toEqual([
			{
				id: 1,
				organizationId: 4,
				promptId: 10,
				promptName: "p",
				projectId: 3,
				target: "draft",
				vendor: "OPENAI",
				fromModel: "gpt-a",
				toModel: "gpt-b",
				retiredOn: "2026-12-11",
				changes: ["temperature: 0.2 → (dropped)"],
				at,
			},
		]);
		expect(prisma.retiredModelMove.findMany).toHaveBeenCalledWith({
			where: { notifiedAt: null },
			include: { prompt: { select: { name: true, projectId: true } } },
			orderBy: { id: "asc" },
		});
	});
});
