import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response } from "express";

vi.mock("@/env", () => ({ env: { NODE_ENV: "test" } }));

vi.mock("../services/file.service", () => ({
	fileService: { getFileUrl: vi.fn() },
}));

import { fileService } from "../services/file.service";
import { FileController, MAX_URL_TTL_SECONDS, MIN_URL_TTL_SECONDS } from "./file.controller";

const getFileUrl = vi.mocked(fileService.getFileUrl);

function makeReq(query: Record<string, string>): Request {
	return {
		params: { fileId: "file-1" },
		query,
		genumMeta: { ids: { projID: 7 } },
	} as unknown as Request;
}

function makeRes() {
	const res = { status: vi.fn(), json: vi.fn() };
	res.status.mockReturnValue(res);
	res.json.mockReturnValue(res);
	return res as unknown as Response & typeof res;
}

describe("FileController.getFileUrl expiresIn", () => {
	const controller = new FileController();

	beforeEach(() => {
		getFileUrl.mockReset();
		getFileUrl.mockResolvedValue("https://storage.example/signed");
	});

	it("defaults to one hour when no expiresIn is given", async () => {
		const res = makeRes();
		await controller.getFileUrl(makeReq({}), res);
		expect(getFileUrl).toHaveBeenCalledWith("file-1", 7, MAX_URL_TTL_SECONDS);
		expect(res.status).toHaveBeenCalledWith(200);
	});

	it("passes a value inside the range through", async () => {
		const res = makeRes();
		await controller.getFileUrl(makeReq({ expiresIn: "600" }), res);
		expect(getFileUrl).toHaveBeenCalledWith("file-1", 7, 600);
	});

	it.each([
		["below the minimum", String(MIN_URL_TTL_SECONDS - 1)],
		["above the maximum", String(MAX_URL_TTL_SECONDS + 1)],
		["a week", String(7 * 24 * 3600)],
		["negative", "-1"],
		["not a number", "abc"],
		["fractional", "90.5"],
		["empty", ""],
	])("answers 400 for %s and never signs a URL", async (_label, value) => {
		const res = makeRes();
		await controller.getFileUrl(makeReq({ expiresIn: value }), res);
		expect(res.status).toHaveBeenCalledWith(400);
		expect(getFileUrl).not.toHaveBeenCalled();
	});
});
