import { describe, it, expect, vi, beforeEach } from "vitest";
import { WorkerJobsRepository } from "./WorkerJobsRepository";
import type { PrismaClient } from "@/prisma";

function makeMockPrisma() {
	return { $executeRaw: vi.fn(), workerJob: { findMany: vi.fn() } };
}

/** Flatten a tagged-template call into its SQL text and its bound values. */
function sqlOf(call: unknown[]) {
	const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
	return { sql: strings.join("?").replace(/\s+/g, " "), values };
}

describe("WorkerJobsRepository", () => {
	let prisma: ReturnType<typeof makeMockPrisma>;
	let repo: WorkerJobsRepository;

	beforeEach(() => {
		prisma = makeMockPrisma();
		repo = new WorkerJobsRepository(prisma as unknown as PrismaClient);
	});

	describe("ensure", () => {
		it("inserts the row and ignores a conflict", async () => {
			prisma.$executeRaw.mockResolvedValue(0);
			await repo.ensure("job");
			const { sql, values } = sqlOf(prisma.$executeRaw.mock.calls[0]);
			expect(sql).toContain('INSERT INTO "WorkerJob"');
			expect(sql).toContain("ON CONFLICT");
			expect(sql).toContain("DO NOTHING");
			expect(values).toEqual(["job"]);
		});
	});

	describe("claim", () => {
		const slot = new Date("2026-12-16T10:00:00.000Z");

		it("sends the claim UPDATE with name, slot, replica id and timeout", async () => {
			prisma.$executeRaw.mockResolvedValue(1);
			await repo.claim("job", slot, "replica-a", 60000);
			const { sql, values } = sqlOf(prisma.$executeRaw.mock.calls[0]);
			expect(sql).toContain('UPDATE "WorkerJob"');
			expect(sql).toContain('"slot" IS NULL OR "slot" <');
			expect(sql).toContain(
				`"lockedUntil" = (now() AT TIME ZONE 'UTC') + (? * interval '1 millisecond')`,
			);
			expect(sql).toContain(`"lockedUntil" IS NULL OR "lockedUntil" < (now() AT TIME ZONE 'UTC')`);
			expect(sql).not.toMatch(/now\(\)(?! AT TIME ZONE 'UTC')/);
			expect(values).toEqual(expect.arrayContaining(["job", slot, "replica-a", 60000]));
		});

		it("returns true when one row was claimed", async () => {
			prisma.$executeRaw.mockResolvedValue(1);
			expect(await repo.claim("job", slot, "a", 1000)).toBe(true);
		});

		it("returns false when no row was claimed", async () => {
			prisma.$executeRaw.mockResolvedValue(0);
			expect(await repo.claim("job", slot, "b", 1000)).toBe(false);
		});
	});

	describe("finish", () => {
		it("only clears the lock of the replica that finishes", async () => {
			prisma.$executeRaw.mockResolvedValue(1);
			await repo.finish("job", "me", { status: "ok", ms: 12 });
			const { sql, values } = sqlOf(prisma.$executeRaw.mock.calls[0]);
			expect(sql).toContain('UPDATE "WorkerJob"');
			expect(sql).toContain('"lockedBy" = ?');
			expect(sql).toContain(`"lastRunAt" = (now() AT TIME ZONE 'UTC')`);
			expect(sql).not.toMatch(/now\(\)(?! AT TIME ZONE 'UTC')/);
			expect(values).toContain("me");
			expect(values).toContain("ok");
			expect(values).toContain(12);
			expect(values).toContain(null);
		});

		it("returns whether its row matched", async () => {
			prisma.$executeRaw.mockResolvedValueOnce(1);
			expect(await repo.finish("job", "me", { status: "ok", ms: 1 })).toBe(true);
			prisma.$executeRaw.mockResolvedValueOnce(0);
			expect(await repo.finish("job", "me", { status: "ok", ms: 1 })).toBe(false);
		});

		it("truncates the error to 2000 characters", async () => {
			prisma.$executeRaw.mockResolvedValue(1);
			await repo.finish("job", "me", { status: "error", ms: 1, error: "x".repeat(5000) });
			const { values } = sqlOf(prisma.$executeRaw.mock.calls[0]);
			expect(values).toContain("x".repeat(2000));
			expect(values).not.toContain("x".repeat(5000));
		});

		it("records no error on ok even if one is passed", async () => {
			prisma.$executeRaw.mockResolvedValue(1);
			await repo.finish("job", "me", { status: "ok", ms: 1, error: "stale" });
			const { values } = sqlOf(prisma.$executeRaw.mock.calls[0]);
			expect(values).not.toContain("stale");
		});
	});

	describe("listRuns", () => {
		it("reads every job's name and last run", async () => {
			const rows = [{ name: "job", lastRunAt: null }];
			prisma.workerJob.findMany.mockResolvedValue(rows);
			expect(await repo.listRuns()).toBe(rows);
			expect(prisma.workerJob.findMany).toHaveBeenCalledWith({
				select: { name: true, lastRunAt: true },
			});
		});
	});
});
