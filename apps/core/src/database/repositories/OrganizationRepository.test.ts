import { describe, it, expect, vi, beforeEach } from "vitest";
import { FULL_QUOTA_SUPPRESS_MS, OrganizationRepository } from "./OrganizationRepository";
import type { PrismaClient, User } from "@/prisma";

function makeMockPrisma() {
	return {
		organization: { findUnique: vi.fn(), create: vi.fn() },
		organizationQuota: {
			update: vi.fn(),
			findUniqueOrThrow: vi.fn(),
			updateMany: vi.fn(),
			findUnique: vi.fn(),
		},
		$queryRaw: vi.fn(),
	};
}

describe("OrganizationRepository.getAlertAudience", () => {
	let prisma: ReturnType<typeof makeMockPrisma>;
	let repo: OrganizationRepository;

	beforeEach(() => {
		prisma = makeMockPrisma();
		repo = new OrganizationRepository(prisma as unknown as PrismaClient);
	});

	it("reads the owners' and admins' addresses", async () => {
		prisma.organization.findUnique.mockResolvedValue({
			id: 4,
			name: "Acme",
			members: [{ user: { email: "o@acme.io" } }, { user: { email: "a@acme.io" } }],
		});

		expect(await repo.getAlertAudience(4)).toEqual({
			id: 4,
			name: "Acme",
			emails: ["o@acme.io", "a@acme.io"],
		});
		expect(prisma.organization.findUnique).toHaveBeenCalledWith({
			where: { id: 4 },
			select: {
				id: true,
				name: true,
				members: {
					where: { role: { in: ["OWNER", "ADMIN"] } },
					select: { user: { select: { email: true } } },
				},
			},
		});
	});

	it("returns null for an organization that is gone", async () => {
		prisma.organization.findUnique.mockResolvedValue(null);
		expect(await repo.getAlertAudience(4)).toBeNull();
	});
});

describe("OrganizationRepository creators", () => {
	let prisma: ReturnType<typeof makeMockPrisma>;
	let repo: OrganizationRepository;

	beforeEach(() => {
		prisma = makeMockPrisma();
		prisma.organization.create.mockResolvedValue({ id: 1, projects: [] });
		repo = new OrganizationRepository(prisma as unknown as PrismaClient);
	});

	const quotaOf = () => prisma.organization.create.mock.calls[0][0].data.quota;

	it("creates a personal organization with its grant", async () => {
		await repo.createPersonalOrganization({ id: 7, email: "u@acme.io" } as User);
		expect(quotaOf()).toEqual({ create: { balance: 5, grantedAmount: 5 } });
	});

	it("creates a shared organization with an empty grant", async () => {
		await repo.createSharedOrganization("Acme", "", 7);
		expect(quotaOf()).toEqual({ create: { balance: 0, grantedAmount: 0 } });
	});

	it("creates the system organization with an empty grant", async () => {
		await repo.createSystemOrganization("System", "", "P", "");
		expect(quotaOf()).toEqual({ create: { balance: 0, grantedAmount: 0 } });
	});
});

describe("OrganizationRepository quota", () => {
	let prisma: ReturnType<typeof makeMockPrisma>;
	let repo: OrganizationRepository;
	const grantedAt = new Date("2026-12-19T09:00:00.000Z");
	const NOW = new Date("2026-12-20T09:00:00.000Z");

	beforeEach(() => {
		prisma = makeMockPrisma();
		repo = new OrganizationRepository(prisma as unknown as PrismaClient);
		vi.spyOn(console, "log").mockImplementation(() => {});
	});

	it("charges in one statement and returns both balances", async () => {
		const row = {
			organizationId: 4,
			previousBalance: 1.2,
			balance: 0.7,
			grantedAmount: 5,
			grantedAt,
			notifiedLevel: 0,
		};
		prisma.$queryRaw.mockResolvedValue([row]);

		expect(await repo.chargeQuota(4, 0.5)).toEqual(row);
		expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
		expect(prisma.organizationQuota.update).not.toHaveBeenCalled();
		expect(prisma.organizationQuota.findUniqueOrThrow).not.toHaveBeenCalled();
		const sql = (prisma.$queryRaw.mock.calls[0][0] as string[]).join("?");
		expect(sql).toContain("FOR UPDATE");
		expect(sql).toContain("GREATEST(");
		expect(prisma.$queryRaw.mock.calls[0].slice(1)).toEqual(expect.arrayContaining([4, 0.5]));
	});

	it("a missing quota row is null", async () => {
		prisma.$queryRaw.mockResolvedValue([]);
		expect(await repo.chargeQuota(4, 0.5)).toBeNull();
	});

	it("never sends a NaN, infinite, zero or negative charge", async () => {
		for (const amount of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
			expect(await repo.chargeQuota(4, amount)).toBeNull();
		}
		expect(prisma.$queryRaw).not.toHaveBeenCalled();
	});

	it("warns about a charge that is not a number, not about a free one", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await repo.chargeQuota(4, 0);
		await repo.chargeQuota(4, -1);
		expect(warn).not.toHaveBeenCalled();

		await repo.chargeQuota(4, Number.NaN);
		await repo.chargeQuota(4, Number.NEGATIVE_INFINITY);
		expect(warn).toHaveBeenCalledTimes(2);
		expect(warn.mock.calls[0][0]).toContain("NaN");
		warn.mockRestore();
	});

	it("records only for the grant that was charged", async () => {
		prisma.organizationQuota.updateMany.mockResolvedValue({ count: 0 });
		expect(await repo.recordQuotaNotice(4, 80, grantedAt, NOW)).toBe(false);
		expect(prisma.organizationQuota.updateMany).toHaveBeenCalledWith({
			where: { organizationId: 4, notifiedLevel: { lt: 80 }, grantedAt },
			data: { notifiedLevel: 80, notifiedAt: NOW },
		});

		prisma.organizationQuota.updateMany.mockResolvedValue({ count: 1 });
		expect(await repo.recordQuotaNotice(4, 100, grantedAt, NOW)).toBe(true);
	});

	it("the 100% notice suppresses for 7 days", async () => {
		const at = (ms: number) => new Date(NOW.getTime() - ms);
		const active = async (row: unknown) => {
			prisma.organizationQuota.findUnique.mockResolvedValue(row);
			return repo.isFullQuotaNoticeActive(4, NOW);
		};

		expect(FULL_QUOTA_SUPPRESS_MS).toBe(7 * 86_400_000);
		expect(
			await active({ notifiedLevel: 100, notifiedAt: at(FULL_QUOTA_SUPPRESS_MS - 1) }),
		).toBe(true);
		expect(await active({ notifiedLevel: 100, notifiedAt: at(FULL_QUOTA_SUPPRESS_MS) })).toBe(
			false,
		);
		expect(await active({ notifiedLevel: 80, notifiedAt: NOW })).toBe(false);
		expect(await active({ notifiedLevel: 100, notifiedAt: null })).toBe(false);
		expect(await active(null)).toBe(false);
		expect(prisma.organizationQuota.findUnique).toHaveBeenCalledWith({
			where: { organizationId: 4 },
			select: { notifiedLevel: true, notifiedAt: true },
		});
	});
});
