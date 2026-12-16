import { describe, it, expect, vi, beforeEach } from "vitest";
import { ProviderKeysRepository } from "./ProviderKeysRepository";
import { AiVendor, type PrismaClient } from "@/prisma";

function makeMockPrisma() {
	return {
		organizationApiKey: {
			findUnique: vi.fn(),
			upsert: vi.fn(),
		},
	};
}

const ORG = 1;
const vendor = AiVendor.CUSTOM_OPENAI_COMPATIBLE;

describe("ProviderKeysRepository custom provider", () => {
	let mockPrisma: ReturnType<typeof makeMockPrisma>;
	let repo: ProviderKeysRepository;

	beforeEach(() => {
		mockPrisma = makeMockPrisma();
		repo = new ProviderKeysRepository(mockPrisma as unknown as PrismaClient);
	});

	it("selects the public view without the secret key", async () => {
		await repo.getCustomProviderPublic(ORG);

		const args = mockPrisma.organizationApiKey.findUnique.mock.calls[0][0];
		expect(args.select).toBeDefined();
		expect(args.select.key).toBeUndefined();
		expect(args.select.publicKey).toBe(true);
		expect(args.include).toBeUndefined();
	});

	it("keeps the stored key when an update carries no key", async () => {
		await repo.upsertCustomProvider(ORG, {
			vendor,
			key: "",
			name: "Renamed",
			baseUrl: "https://llm.example.com/v1",
		});

		const args = mockPrisma.organizationApiKey.upsert.mock.calls[0][0];
		expect(args.update).not.toHaveProperty("key");
		expect(args.update).not.toHaveProperty("publicKey");
		expect(args.update.name).toBe("Renamed");
		expect(args.update.baseUrl).toBe("https://llm.example.com/v1");
		// creating without a key is still allowed (providers without auth)
		expect(args.create.key).toBe("");
		expect(args.create.publicKey).toBe("(no key)");
	});

	it("replaces the stored key when an update carries a new one", async () => {
		await repo.upsertCustomProvider(ORG, {
			vendor,
			key: "sk-new-secret-1234",
			baseUrl: "https://llm.example.com/v1",
		});

		const args = mockPrisma.organizationApiKey.upsert.mock.calls[0][0];
		expect(args.update.key).toBe("sk-new-secret-1234");
		expect(args.update.publicKey).toBe("sk-...1234");
		expect(args.create.key).toBe("sk-new-secret-1234");
	});
});
