import { describe, it, expect, vi, beforeEach } from "vitest";
import { AlertIncidentsRepository } from "./AlertIncidentsRepository";
import type { PrismaClient } from "@/prisma";

function makeMockPrisma() {
	return {
		alertIncident: {
			findMany: vi.fn(),
			findFirst: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
			updateMany: vi.fn(),
		},
	};
}

describe("AlertIncidentsRepository", () => {
	let prisma: ReturnType<typeof makeMockPrisma>;
	let repo: AlertIncidentsRepository;
	const at = new Date("2026-12-15T10:00:00.000Z");

	beforeEach(() => {
		prisma = makeMockPrisma();
		repo = new AlertIncidentsRepository(prisma as unknown as PrismaClient);
	});

	it("listOpen reads only open incidents", async () => {
		prisma.alertIncident.findMany.mockResolvedValue([]);
		await repo.listOpen();
		expect(prisma.alertIncident.findMany).toHaveBeenCalledWith({ where: { status: "open" } });
	});

	const key = { scope: "org", organizationId: 4, vendor: "OPENAI", kind: "provider_auth" } as const;
	const lastError = new Date("2026-12-15T09:57:00.000Z");

	it("open stamps firstSeenAt with the run and lastErrorAt with the window's last error", async () => {
		prisma.alertIncident.create.mockResolvedValue({ id: 1 });
		await repo.open(key, at, lastError, 5);
		expect(prisma.alertIncident.create).toHaveBeenCalledWith({
			data: {
				scope: "org",
				organizationId: 4,
				vendor: "OPENAI",
				kind: "provider_auth",
				status: "open",
				firstSeenAt: at,
				lastErrorAt: lastError,
				errorCount: 5,
			},
		});
	});

	describe("open racing another run", () => {
		it.each([
			["P2002", { code: "P2002" }],
			["23505 through the pg adapter", { meta: { driverAdapterError: { cause: { originalCode: "23505" } } } }],
		])("returns the open row the other run created (%s)", async (_, err) => {
			prisma.alertIncident.create.mockRejectedValue(Object.assign(new Error("unique"), err));
			prisma.alertIncident.findFirst.mockResolvedValue({ id: 3 });

			expect(await repo.open(key, at, lastError, 5)).toEqual({ id: 3 });
			expect(prisma.alertIncident.findFirst).toHaveBeenCalledWith({
				where: { ...key, status: "open" },
			});
		});

		it("rethrows when the conflicting row is gone by the time it is read", async () => {
			const err = Object.assign(new Error("unique"), { code: "P2002" });
			prisma.alertIncident.create.mockRejectedValue(err);
			prisma.alertIncident.findFirst.mockResolvedValue(null);

			await expect(repo.open(key, at, lastError, 5)).rejects.toBe(err);
		});

		it("rethrows any other error without reading", async () => {
			const err = Object.assign(new Error("down"), { code: "P1001" });
			prisma.alertIncident.create.mockRejectedValue(err);

			await expect(repo.open(key, at, lastError, 5)).rejects.toBe(err);
			expect(prisma.alertIncident.findFirst).not.toHaveBeenCalled();
		});
	});

	it("extend moves lastErrorAt and replaces errorCount", async () => {
		await repo.extend(7, at, 9);
		expect(prisma.alertIncident.update).toHaveBeenCalledWith({
			where: { id: 7 },
			data: { lastErrorAt: at, errorCount: 9 },
		});
	});

	describe("recordNotified", () => {
		it("increments notifyCount only if it has not moved", async () => {
			prisma.alertIncident.updateMany.mockResolvedValue({ count: 1 });
			expect(await repo.recordNotified(7, 2, at, false)).toBe(true);
			expect(prisma.alertIncident.updateMany).toHaveBeenCalledWith({
				where: { id: 7, notifyCount: 2 },
				data: { notifyCount: { increment: 1 }, lastNotifiedAt: at },
			});
		});

		it("returns false when another run recorded the event first", async () => {
			prisma.alertIncident.updateMany.mockResolvedValue({ count: 0 });
			expect(await repo.recordNotified(7, 2, at, false)).toBe(false);
		});

		it("resolves the incident with a resolved event", async () => {
			prisma.alertIncident.updateMany.mockResolvedValue({ count: 1 });
			await repo.recordNotified(7, 2, at, true);
			expect(prisma.alertIncident.updateMany).toHaveBeenCalledWith({
				where: { id: 7, notifyCount: 2 },
				data: {
					notifyCount: { increment: 1 },
					lastNotifiedAt: at,
					status: "resolved",
					resolvedAt: at,
				},
			});
		});
	});

	it("close resolves without touching the notify fields", async () => {
		await repo.close(7, at);
		expect(prisma.alertIncident.update).toHaveBeenCalledWith({
			where: { id: 7 },
			data: { status: "resolved", resolvedAt: at },
		});
	});
});
