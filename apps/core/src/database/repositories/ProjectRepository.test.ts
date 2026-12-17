import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashApiKey } from "@/auth/apiKeyHash";
import type { PrismaClient } from "@/prisma";
import { ProjectRepository } from "./ProjectRepository";

function makeMockPrisma() {
	return {
		projectApiKey: { create: vi.fn(), findUnique: vi.fn() },
	};
}

describe("ProjectRepository project API keys", () => {
	let prisma: ReturnType<typeof makeMockPrisma>;
	let repo: ProjectRepository;

	beforeEach(() => {
		prisma = makeMockPrisma();
		repo = new ProjectRepository(prisma as unknown as PrismaClient);
	});

	describe("newProjectApiKey", () => {
		it("stores only the hash of the token, never the token", async () => {
			prisma.projectApiKey.create.mockImplementation(async ({ data }) => ({ id: 1, ...data }));
			const { key } = await repo.newProjectApiKey(10, "ci", 7);

			const { data } = prisma.projectApiKey.create.mock.calls[0][0];
			expect(key).toMatch(/^[0-9a-f]{128}$/);
			expect(data).not.toHaveProperty("key");
			expect(data.keyHash).toBe(hashApiKey(key));
			expect(data.publicKey).toBe(`${key.slice(0, 5)}...${key.slice(-5)}`);
			expect(data).toMatchObject({ name: "ci", projectId: 10, authorId: 7 });
		});

		it("returns the full key once, from the generated value, but not the hash", async () => {
			prisma.projectApiKey.create.mockResolvedValue({ id: 1, name: "ci", publicKey: "p" });
			const result = await repo.newProjectApiKey(10, "ci", 7);

			const args = prisma.projectApiKey.create.mock.calls[0][0];
			expect(args.omit).toEqual({ keyHash: true });
			expect(args.select).toBeUndefined();
			expect(result).toEqual({ id: 1, name: "ci", publicKey: "p", key: expect.any(String) });
			expect(hashApiKey(result.key)).toBe(args.data.keyHash);
		});

		it("mints a different token each time", async () => {
			prisma.projectApiKey.create.mockResolvedValue({ id: 1 });
			const first = await repo.newProjectApiKey(10, "a", 7);
			const second = await repo.newProjectApiKey(10, "b", 7);
			const [a, b] = prisma.projectApiKey.create.mock.calls.map((c) => c[0].data);
			expect(first.key).not.toBe(second.key);
			expect(a.keyHash).not.toBe(b.keyHash);
		});
	});

	describe("getProjectApiKeyByToken", () => {
		it("looks the key up by the hash of the presented token, never by plaintext", async () => {
			prisma.projectApiKey.findUnique.mockResolvedValue({ id: 3, projectId: 10 });
			const token = "f".repeat(128);

			expect(await repo.getProjectApiKeyByToken(token)).toEqual({ id: 3, projectId: 10 });
			expect(prisma.projectApiKey.findUnique).toHaveBeenCalledTimes(1);
			expect(prisma.projectApiKey.findUnique).toHaveBeenCalledWith({
				where: { keyHash: hashApiKey(token) },
				omit: { keyHash: true },
			});
		});

		it("returns null for an unknown token without a second lookup", async () => {
			prisma.projectApiKey.findUnique.mockResolvedValue(null);
			expect(await repo.getProjectApiKeyByToken("nope")).toBeNull();
			expect(prisma.projectApiKey.findUnique).toHaveBeenCalledTimes(1);
		});
	});
});
