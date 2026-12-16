import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./storage", () => ({
	storage: {
		putObject: vi.fn(),
		createSignedReadUrl: vi.fn(async () => "https://s3/signed"),
	},
}));

vi.mock("@/database/db", () => ({
	db: {
		file: {
			createFile: vi.fn(async (data: Record<string, unknown>) => ({
				id: "f1",
				createdAt: new Date(0),
				...data,
			})),
			getFileById: vi.fn(),
		},
	},
}));

import { storage } from "./storage";
import { db } from "@/database/db";
import { FileService } from "./file.service";

describe("FileService", () => {
	const service = new FileService();

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("stores an allowed upload with the canonical type", async () => {
		await service.uploadFile(Buffer.from("x"), "photo.jpg", "image/jpg", 1, 2);
		const put = vi.mocked(storage.putObject).mock.calls[0][0];
		expect(put.contentType).toBe("image/jpeg");
		expect(put.contentDisposition).toMatch(/^inline; /);
		expect(vi.mocked(db.file.createFile).mock.calls[0][0]).toMatchObject({
			contentType: "image/jpeg",
		});
	});

	it.each([
		["x.png", "text/html"],
		["x.svg", "image/svg+xml"],
		["x.html", "text/html"],
		["x.js", "application/javascript"],
	])("refuses %s declared as %s", async (name, type) => {
		await expect(service.uploadFile(Buffer.from("x"), name, type, 1, 2)).rejects.toThrow(
			"Only JPEG, PNG, GIF, WebP images and PDF files are allowed",
		);
		expect(storage.putObject).not.toHaveBeenCalled();
	});

	it("signs an image URL to open inline with its stored type", async () => {
		vi.mocked(db.file.getFileById).mockResolvedValue({
			key: "k",
			name: "a.png",
			contentType: "image/png",
		} as never);
		await service.getFileUrl("f1", 2);
		expect(vi.mocked(storage.createSignedReadUrl).mock.calls[0][1]).toMatchObject({
			responseContentType: "image/png",
			responseContentDisposition: expect.stringMatching(/^inline; /),
		});
	});

	it("signs a file of any other stored type as an opaque download", async () => {
		vi.mocked(db.file.getFileById).mockResolvedValue({
			key: "k",
			name: "legacy.svg",
			contentType: "image/svg+xml",
		} as never);
		await service.getFileUrl("f1", 2);
		expect(vi.mocked(storage.createSignedReadUrl).mock.calls[0][1]).toMatchObject({
			responseContentType: "application/octet-stream",
			responseContentDisposition: expect.stringMatching(/^attachment; /),
		});
	});
});
