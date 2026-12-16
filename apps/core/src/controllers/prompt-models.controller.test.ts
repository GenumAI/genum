import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response } from "express";

vi.mock("@/env", () => ({
	env: { FRONTEND_URL: "https://lab.genum.ai", INSTANCE_TYPE: "local" },
}));

vi.mock("@/database/db", () => ({
	db: {
		languageModels: {
			getModelById: vi.fn(),
			getModelByIdForOrg: vi.fn(),
			getModelConfig: vi.fn(),
		},
	},
}));

import { db } from "@/database/db";
import { PromptModelsController } from "./prompt-models.controller";

const CALLER_ORG = 1;

function makeReq(id: string): Request {
	return {
		params: { id },
		genumMeta: { ids: { userID: 5, orgID: CALLER_ORG, projID: 10 } },
	} as unknown as Request;
}

function makeRes() {
	const captured: { statusCode: number; body: unknown } = { statusCode: 0, body: undefined };
	const res = {
		status(code: number) {
			captured.statusCode = code;
			return this;
		},
		json(payload: unknown) {
			captured.body = payload;
			return this;
		},
	};
	return { res: res as unknown as Response, captured };
}

describe("PromptModelsController.getModelConfig", () => {
	let controller: PromptModelsController;

	beforeEach(() => {
		vi.clearAllMocks();
		controller = new PromptModelsController();
	});

	it("looks the model up within the caller's organization", async () => {
		vi.mocked(db.languageModels.getModelByIdForOrg).mockResolvedValue({
			id: 3,
			name: "gpt-4o",
			vendor: "OPENAI",
			parametersConfig: null,
		} as never);
		vi.mocked(db.languageModels.getModelConfig).mockResolvedValue({ name: "gpt-4o" } as never);
		const { res, captured } = makeRes();

		await controller.getModelConfig(makeReq("3"), res);

		expect(db.languageModels.getModelByIdForOrg).toHaveBeenCalledWith(CALLER_ORG, 3);
		expect(db.languageModels.getModelById).not.toHaveBeenCalled();
		expect(captured.statusCode).toBe(200);
	});

	it("answers 404 for a model the organization cannot see", async () => {
		vi.mocked(db.languageModels.getModelByIdForOrg).mockResolvedValue(null as never);
		const { res, captured } = makeRes();

		await controller.getModelConfig(makeReq("99"), res);

		expect(captured.statusCode).toBe(404);
		expect(db.languageModels.getModelConfig).not.toHaveBeenCalled();
	});
});
