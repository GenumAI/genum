import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@/prisma";
import { LogRetentionRepository } from "./LogRetentionRepository";

function makeMockPrisma() {
	return {
		logRetentionEpoch: { create: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
	};
}

describe("LogRetentionRepository", () => {
	let prisma: ReturnType<typeof makeMockPrisma>;
	let repo: LogRetentionRepository;

	beforeEach(() => {
		prisma = makeMockPrisma();
		repo = new LogRetentionRepository(prisma as unknown as PrismaClient);
	});

	it("append(null) creates a forever epoch", async () => {
		prisma.logRetentionEpoch.create.mockResolvedValue({ id: 1, days: null });
		await repo.append(null);
		expect(prisma.logRetentionEpoch.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ days: null }),
		});
	});

	it("list() orders by effectiveAt, then id", async () => {
		prisma.logRetentionEpoch.findMany.mockResolvedValue([]);
		await repo.list();
		expect(prisma.logRetentionEpoch.findMany).toHaveBeenCalledWith({
			orderBy: [{ effectiveAt: "asc" }, { id: "asc" }],
		});
	});

	it("latest() reads the last epoch in the same order", async () => {
		prisma.logRetentionEpoch.findFirst.mockResolvedValue(null);
		expect(await repo.latest()).toBeNull();
		expect(prisma.logRetentionEpoch.findFirst).toHaveBeenCalledWith({
			orderBy: [{ effectiveAt: "desc" }, { id: "desc" }],
		});
	});
});
