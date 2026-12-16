import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/env", () => ({
	env: { FRONTEND_URL: "https://lab.genum.ai", INSTANCE_TYPE: "cloud" },
}));

vi.mock("@/database/db", () => ({
	db: {
		organization: { getQuotaByOrgId: vi.fn(), chargeQuota: vi.fn() },
		languageModels: { getModelById: vi.fn(), isModelDisabled: vi.fn() },
		providerKeys: { getApiKeyById: vi.fn() },
		placeholders: { getPlaceholdersByPromptID: vi.fn() },
	},
}));

vi.mock("@/services/quota/send", () => ({ noticeQuotaInBackground: vi.fn() }));
vi.mock("@/services/logger/logger", () => ({ logUsage: vi.fn(async () => {}) }));
vi.mock("@/ai/providers", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/ai/providers")>()),
	generateOpenAI: vi.fn(),
}));

import { db } from "@/database/db";
import { generateOpenAI } from "@/ai/providers";
import { logUsage } from "@/services/logger/logger";
import { runPrompt } from "./run";
import type { runPromptParams } from "./types";
import { SourceType } from "@/services/logger";
import { PROVIDER_UNREACHABLE } from "@/utils/egress/custom-endpoint";

const PARAMS = {
	prompt: { id: 7, value: "do this", languageModelId: 3, languageModelConfig: {} },
	question: "q",
	source: SourceType.testcase,
	userOrgId: 1,
	userProjectId: 2,
	user_id: 4,
} as unknown as runPromptParams;

describe("runPrompt with a custom provider on cloud", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(db.organization.getQuotaByOrgId).mockResolvedValue({ id: 1 } as never);
		vi.mocked(db.languageModels.isModelDisabled).mockResolvedValue(false as never);
		vi.mocked(db.languageModels.getModelById).mockResolvedValue({
			id: 3,
			name: "llama",
			vendor: "CUSTOM_OPENAI_COMPATIBLE",
			promptPrice: 0,
			completionPrice: 0,
			apiKeyId: 9,
		} as never);
		vi.mocked(db.providerKeys.getApiKeyById).mockResolvedValue({
			key: "k",
			baseUrl: "https://llm.example.com/v1",
		} as never);
		vi.mocked(db.placeholders.getPlaceholdersByPromptID).mockResolvedValue([] as never);
	});

	it("connects through the address-checked fetch", async () => {
		vi.mocked(generateOpenAI).mockResolvedValue({
			answer: "a",
			tokens: { prompt: 1, completion: 1, total: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
			response_time_ms: 1,
		} as never);
		await runPrompt(PARAMS);
		const request = vi.mocked(generateOpenAI).mock.calls[0][0];
		expect(request.baseUrl).toBe("https://llm.example.com/v1");
		expect(typeof request.fetch).toBe("function");
	});

	it("does not pass the upstream response text back", async () => {
		const upstream = Object.assign(new Error("401 internal service banner"), { status: 401 });
		vi.mocked(generateOpenAI).mockRejectedValue(upstream);

		const err = await runPrompt(PARAMS).catch((e) => e);
		expect(err.message).toBe(`${PROVIDER_UNREACHABLE} (HTTP 401)`);
		const logged = vi.mocked(logUsage).mock.calls[0][0] as { description?: string };
		expect(logged.description).not.toContain("banner");
	});
});
