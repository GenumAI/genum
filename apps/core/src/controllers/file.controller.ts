import { z } from "zod";
import type { Request, Response } from "express";
import { fileService } from "../services/file.service";
import multer from "multer";
import { serverErrorMessage } from "@/utils/errorHandler";

/**
 * A signed file URL is a bearer link: anyone holding it can read the file until it expires,
 * Genum account or not. Its lifetime is kept short, and a value outside the range is a
 * client mistake (400), not a storage error.
 */
export const MIN_URL_TTL_SECONDS = 60;
export const MAX_URL_TTL_SECONDS = 3600;
const FileUrlQuerySchema = z.object({
	expiresIn: z.coerce
		.number()
		.int()
		.min(MIN_URL_TTL_SECONDS)
		.max(MAX_URL_TTL_SECONDS)
		.default(MAX_URL_TTL_SECONDS),
});

const upload = multer({
	storage: multer.memoryStorage(),
	limits: {
		fileSize: 50 * 1024 * 1024, // 50MB limit
	},
});

export class FileController {
	// Middleware to handle file upload
	public uploadMiddleware = upload.single("file");

	/**
	 * Upload a file
	 */
	public async uploadFile(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const file = (req as Request & { file?: Express.Multer.File }).file;

		if (!file) {
			return res.status(400).json({ error: "No file provided" });
		}

		try {
			const fileMetadata = await fileService.uploadFile(
				file.buffer,
				file.originalname,
				file.mimetype,
				metadata.orgID,
				metadata.projID,
			);

			res.status(201).json({ file: fileMetadata });
		} catch (error: unknown) {
			res.status(400).json({
				error: error instanceof Error ? error.message : "Failed to upload file",
			});
		}
	}

	/**
	 * List all files for a project
	 */
	public async listFiles(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;

		try {
			const files = await fileService.listProjectFiles(metadata.projID);
			res.status(200).json({ files });
		} catch (error: unknown) {
			console.error(error);
			res.status(500).json({ error: serverErrorMessage(error, "Failed to list files") });
		}
	}

	/**
	 * Get file download URL
	 */
	public async getFileUrl(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const fileId = req.params.fileId as string;
		const expiresIn = FileUrlQuerySchema.safeParse(req.query);
		if (!expiresIn.success) {
			return res.status(400).json({
				error: `expiresIn must be a whole number of seconds from ${MIN_URL_TTL_SECONDS} to ${MAX_URL_TTL_SECONDS}`,
			});
		}

		try {
			const url = await fileService.getFileUrl(
				fileId,
				metadata.projID,
				expiresIn.data.expiresIn,
			);
			if (!url) {
				return res.status(404).json({ error: "File not found" });
			}

			res.status(200).json({ url });
		} catch (error: unknown) {
			console.error(error);
			res.status(500).json({ error: serverErrorMessage(error, "Failed to get file URL") });
		}
	}

	/**
	 * Delete a file
	 */
	public async deleteFile(req: Request, res: Response) {
		const metadata = req.genumMeta.ids;
		const fileId = req.params.fileId as string;

		try {
			const deleted = await fileService.deleteFile(fileId, metadata.projID);
			if (!deleted) {
				return res.status(404).json({ error: "File not found" });
			}

			res.status(200).json({ message: "File deleted successfully" });
		} catch (error: unknown) {
			console.error(error);
			res.status(500).json({ error: serverErrorMessage(error, "Failed to delete file") });
		}
	}
}
