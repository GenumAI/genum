import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	checkPromptAccess,
	checkPlaceholderAccess,
	checkTestcaseAccess,
	getApiKeyByQuota,
	ProviderKeyMissingError,
} from "./AccessService";
import { KeyOwner } from "@/services/logger/types";
import { db } from "@/database/db";
import { isCloudInstance } from "@/utils/env";
import { AiVendor } from "@/prisma";
import { HttpError } from "@/utils/errors";
import type { OrganizationQuota } from "@/prisma";
import { noticeQuotaInBackground } from "@/services/quota/send";

vi.mock("@/database/db", () => ({
	db: {
		prompts: {
			getPromptById: vi.fn(),
		},
		testcases: {
			getTestcaseByID: vi.fn(),
		},
		placeholders: {
			getPlaceholderByIDAndPromptId: vi.fn(),
		},
		providerKeys: {
			getOrganizationApiKey: vi.fn(),
		},
		system: {
			getSystemOrganizationId: vi.fn(),
		},
	},
}));

vi.mock("@/services/quota/send", () => ({ noticeQuotaInBackground: vi.fn() }));

vi.mock("@/utils/env", () => ({
	isCloudInstance: vi.fn(),
}));

describe("AccessService", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("checkPromptAccess", () => {
		it("should return prompt if it exists and belongs to project", async () => {
			const mockPrompt = { id: 1, projectId: 10 };
			vi.mocked(db.prompts.getPromptById).mockResolvedValue(mockPrompt as any);

			const result = await checkPromptAccess(1, 10);
			expect(result).toEqual(mockPrompt);
		});

		it("should throw error if prompt is not found", async () => {
			vi.mocked(db.prompts.getPromptById).mockResolvedValue(null);

			await expect(checkPromptAccess(1, 10)).rejects.toThrow("Prompt is not found");
		});

		it("should throw error if prompt belongs to another project", async () => {
			const mockPrompt = { id: 1, projectId: 20 };
			vi.mocked(db.prompts.getPromptById).mockResolvedValue(mockPrompt as any);

			await expect(checkPromptAccess(1, 10)).rejects.toThrow("Prompt is not found");
		});
	});

	describe("checkTestcaseAccess", () => {
		it("should return testcase if it exists and belongs to project", async () => {
			const mockTestcase = { id: 1, prompt: { projectId: 10 } };
			vi.mocked(db.testcases.getTestcaseByID).mockResolvedValue(mockTestcase as any);

			const result = await checkTestcaseAccess(1, 10);
			expect(result).toEqual(mockTestcase);
		});

		it("should throw error if testcase is not found", async () => {
			vi.mocked(db.testcases.getTestcaseByID).mockResolvedValue(null);

			await expect(checkTestcaseAccess(1, 10)).rejects.toThrow("Testcase is not found");
		});

		it("should throw error if testcase belongs to another project", async () => {
			const mockTestcase = { id: 1, prompt: { projectId: 20 } };
			vi.mocked(db.testcases.getTestcaseByID).mockResolvedValue(mockTestcase as any);

			await expect(checkTestcaseAccess(1, 10)).rejects.toThrow("Testcase is not found");
		});
	});

	describe("checkPlaceholderAccess", () => {
		it("should return the placeholder if it exists and belongs to the prompt", async () => {
			const mockPlaceholder = { id: 1, promptId: 100 };
			vi.mocked(db.placeholders.getPlaceholderByIDAndPromptId).mockResolvedValue(
				mockPlaceholder as any,
			);

			const result = await checkPlaceholderAccess(1, 100);
			expect(result).toEqual(mockPlaceholder);
		});

		it("should throw a 404 HttpError for a placeholder outside the prompt", async () => {
			// `getPlaceholderByIDAndPromptId` scopes its own lookup to `promptId`, so a
			// placeholder id from another prompt resolves to null here, same as a truly
			// missing id -- both are reported identically rather than leaking which case it was.
			vi.mocked(db.placeholders.getPlaceholderByIDAndPromptId).mockResolvedValue(null);

			await expect(checkPlaceholderAccess(1, 100)).rejects.toMatchObject({
				statusCode: 404,
			});
			await expect(checkPlaceholderAccess(1, 100)).rejects.toBeInstanceOf(HttpError);
		});
	});

	describe("status codes", () => {
		// These used to throw a bare Error, which the global handler turned into a 500
		// with a Sentry event -- so every probe for someone else's prompt id looked
		// like a server fault and polluted error monitoring.
		it("reports a missing prompt as 404, not a server error", async () => {
			vi.mocked(db.prompts.getPromptById).mockResolvedValue(null);

			await expect(checkPromptAccess(1, 10)).rejects.toMatchObject({ statusCode: 404 });
		});

		it("reports a prompt from another project as 404", async () => {
			vi.mocked(db.prompts.getPromptById).mockResolvedValue({ id: 1, projectId: 20 } as any);

			await expect(checkPromptAccess(1, 10)).rejects.toBeInstanceOf(HttpError);
		});

		it("reports a missing testcase as 404", async () => {
			vi.mocked(db.testcases.getTestcaseByID).mockResolvedValue(null);

			await expect(checkTestcaseAccess(1, 10)).rejects.toMatchObject({ statusCode: 404 });
		});
	});

	describe("getApiKeyByQuota", () => {
		const mockOrgId = 123;
		const mockVendor = AiVendor.OPENAI;

		/** Only `balance` is read by getApiKeyByQuota. */
		const quotaOf = (balance: number) => ({ balance }) as unknown as OrganizationQuota;

		describe("Cloud Instance", () => {
			beforeEach(() => {
				vi.mocked(isCloudInstance).mockReturnValue(true);
			});

			it("retries the 100% notice from the spent branch", async () => {
				const quota = {
					id: 1,
					organizationId: mockOrgId,
					balance: 0,
					grantedAmount: 5,
					grantedAt: new Date("2026-12-19T09:00:00.000Z"),
					notifiedLevel: 0,
					notifiedAt: null,
					createdAt: new Date(),
					updatedAt: new Date(),
				} as OrganizationQuota;
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue(null);

				await expect(getApiKeyByQuota(quota, mockOrgId, mockVendor)).rejects.toBeInstanceOf(
					ProviderKeyMissingError,
				);
				expect(noticeQuotaInBackground).toHaveBeenCalledWith(quota);
			});

			it("sends no notice while quota remains", async () => {
				vi.mocked(db.system.getSystemOrganizationId).mockResolvedValue(1);
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue({
					key: "sys",
				} as never);

				await getApiKeyByQuota(quotaOf(2), mockOrgId, mockVendor);
				expect(noticeQuotaInBackground).not.toHaveBeenCalled();
			});

			it("should return user API key when balance is 0 or less", async () => {
				const mockApiKey = { key: "user-key" };
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue(
					mockApiKey as any,
				);

				const result = await getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor);

				expect(result).toEqual({
					apiKey: mockApiKey,
					quotaUsed: false,
					keyOwner: KeyOwner.org,
				});
				expect(db.providerKeys.getOrganizationApiKey).toHaveBeenCalledWith(
					mockOrgId,
					mockVendor,
				);
			});

			it("should throw error if user API key is not found when balance is 0", async () => {
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue(null);

				await expect(
					getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor),
				).rejects.toThrow(`No ${mockVendor} API key: this organization's Genum quota is used up and it has no ${mockVendor} key of its own. Add one in the organization settings.`);
			});

			it("treats an empty stored key as missing once quota is spent", async () => {
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue({
					key: "",
				} as never);

				await expect(
					getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor),
				).rejects.toMatchObject({ name: "ProviderKeyMissingError", keyOwner: "org" });
			});

			it("names the organization as the missing key's owner once quota is spent", async () => {
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue(null);

				await expect(
					getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor),
				).rejects.toMatchObject({
					name: "ProviderKeyMissingError",
					keyOwner: "org",
					statusCode: 400,
					message: `No ${mockVendor} API key: this organization's Genum quota is used up and it has no ${mockVendor} key of its own. Add one in the organization settings.`,
				});
			});

			it("names Genum as the missing key's owner while quota remains", async () => {
				vi.mocked(db.system.getSystemOrganizationId).mockResolvedValue(1);
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue({
					key: "",
				} as any);

				const error = await getApiKeyByQuota(quotaOf(5), mockOrgId, mockVendor).catch(
					(e) => e,
				);

				expect(error).toBeInstanceOf(ProviderKeyMissingError);
				expect(error).toMatchObject({
					keyOwner: "genum",
					message: `System API key not found for ${mockVendor}`,
				});
				// An operator fault, not the caller's: errorHandler answers 500 and reports it.
				expect(error.statusCode).toBe(500);
			});

			it("should return system API key when balance is positive", async () => {
				const mockSystemId = 1;
				const mockSystemApiKey = { key: "system-key" };
				vi.mocked(db.system.getSystemOrganizationId).mockResolvedValue(mockSystemId);
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue(
					mockSystemApiKey as any,
				);

				const result = await getApiKeyByQuota(
					quotaOf(100),
					mockOrgId,
					mockVendor,
				);

				expect(result).toEqual({
					apiKey: mockSystemApiKey,
					quotaUsed: true,
					keyOwner: KeyOwner.genum,
				});
				expect(db.system.getSystemOrganizationId).toHaveBeenCalled();
				expect(db.providerKeys.getOrganizationApiKey).toHaveBeenCalledWith(
					mockSystemId,
					mockVendor,
				);
			});
		});

		describe("Local Instance", () => {
			const SYSTEM_ORG_ID = 1;

			/** Serves a different key per organization, as the database would. */
			function keysByOrg(keys: Record<number, { key: string } | null>) {
				vi.mocked(db.system.getSystemOrganizationId).mockResolvedValue(SYSTEM_ORG_ID);
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockImplementation(
					async (orgId: number) =>
						(keys[orgId] ?? null) as Awaited<
							ReturnType<typeof db.providerKeys.getOrganizationApiKey>
						>,
				);
			}

			beforeEach(() => {
				vi.mocked(isCloudInstance).mockReturnValue(false);
			});

			it("should return the organization's own key when it has one", async () => {
				keysByOrg({
					[mockOrgId]: { key: "org-key" },
					[SYSTEM_ORG_ID]: { key: "system-key" },
				});

				const result = await getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor);

				expect(result).toEqual({
					apiKey: { key: "org-key" },
					quotaUsed: false,
					keyOwner: KeyOwner.org,
				});
			});

			it("should not fall back to the system key when the organization has its own", async () => {
				keysByOrg({
					[mockOrgId]: { key: "org-key" },
					[SYSTEM_ORG_ID]: { key: "system-key" },
				});

				await getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor);

				expect(db.providerKeys.getOrganizationApiKey).not.toHaveBeenCalledWith(
					SYSTEM_ORG_ID,
					mockVendor,
				);
			});

			it("should fall back to the system key when the organization has none", async () => {
				// The documented self-hosted setup: keys come from the root .env, which
				// seeds them into the system organization.
				keysByOrg({ [mockOrgId]: null, [SYSTEM_ORG_ID]: { key: "system-key" } });

				const result = await getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor);

				// Genum's key, but nothing is charged: owner and billing are separate facts.
				expect(result).toMatchObject({ quotaUsed: false, keyOwner: KeyOwner.genum });
				expect(result.apiKey).toEqual({ key: "system-key" });
			});

			it("should treat an empty stored key as missing and fall back", async () => {
				// Seeding creates a row per vendor even when its .env variable is unset.
				keysByOrg({ [mockOrgId]: { key: "" }, [SYSTEM_ORG_ID]: { key: "system-key" } });

				const result = await getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor);

				expect(result).toEqual({
					apiKey: { key: "system-key" },
					quotaUsed: false,
					keyOwner: KeyOwner.genum,
				});
			});

			it("should never charge quota on a local instance", async () => {
				keysByOrg({ [mockOrgId]: null, [SYSTEM_ORG_ID]: { key: "system-key" } });

				const result = await getApiKeyByQuota(
					quotaOf(100),
					mockOrgId,
					mockVendor,
				);

				expect(result.quotaUsed).toBe(false);
			});

			it("should throw error if system organization ID is not found", async () => {
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue(null);
				vi.mocked(db.system.getSystemOrganizationId).mockResolvedValue(null);

				await expect(
					getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor),
				).rejects.toThrow("System organization ID not found in database");
			});

			it("should throw error if neither the organization nor the system has a key", async () => {
				keysByOrg({ [mockOrgId]: null, [SYSTEM_ORG_ID]: null });

				await expect(
					getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor),
				).rejects.toThrow(`System API key not found for ${mockVendor}`);
			});

			it("names Genum when a self-hosted instance has neither key", async () => {
				keysByOrg({ [mockOrgId]: null, [SYSTEM_ORG_ID]: null });

				await expect(
					getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor),
				).rejects.toMatchObject({ keyOwner: "genum" });
			});

			it("leaves a missing system organization a plain error", async () => {
				vi.mocked(db.providerKeys.getOrganizationApiKey).mockResolvedValue(null);
				vi.mocked(db.system.getSystemOrganizationId).mockResolvedValue(null);

				await expect(
					getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor),
				).rejects.not.toBeInstanceOf(ProviderKeyMissingError);
			});

			it("should throw error if the only key found is empty", async () => {
				keysByOrg({ [mockOrgId]: { key: "" }, [SYSTEM_ORG_ID]: { key: "" } });

				await expect(
					getApiKeyByQuota(quotaOf(0), mockOrgId, mockVendor),
				).rejects.toThrow(`System API key not found for ${mockVendor}`);
			});
		});
	});
});
