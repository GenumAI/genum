import { describe, it, expect, vi, beforeEach } from "vitest";
import { OrganizationRepository } from "./OrganizationRepository";
import type { PrismaClient } from "@/prisma";

function makeMockPrisma() {
	return { organization: { findUnique: vi.fn() } };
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
