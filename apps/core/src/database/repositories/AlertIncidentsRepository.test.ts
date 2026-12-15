import { describe, it, expect, vi, beforeEach } from "vitest";
import { AlertIncidentsRepository } from "./AlertIncidentsRepository";
import type { PrismaClient } from "@/prisma";

function makeMockPrisma() {
	return {
		alertIncident: {
			findMany: vi.fn(),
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

	it("open creates an open incident first seen and last erroring at the same instant", async () => {
		prisma.alertIncident.create.mockResolvedValue({ id: 1 });
		await repo.open(
			{ scope: "org", organizationId: 4, vendor: "OPENAI", kind: "provider_auth" },
			at,
			5,
		);
		expect(prisma.alertIncident.create).toHaveBeenCalledWith({
			data: {
				scope: "org",
				organizationId: 4,
				vendor: "OPENAI",
				kind: "provider_auth",
				status: "open",
				firstSeenAt: at,
				lastErrorAt: at,
				errorCount: 5,
			},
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
