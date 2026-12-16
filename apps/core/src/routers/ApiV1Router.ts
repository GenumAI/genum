import { Router } from "express";
import { ApiV1Controller } from "../controllers/apiv1.controller";
import { asyncHandler } from "@/utils/asyncHandler";
import { requireApiKey } from "@/auth/apiKey";
import { largeJsonBody } from "@/middleware/body-limits";

export function createApiV1Router(): Router {
	const router = Router();
	const controller = new ApiV1Controller();

	// The key first, then the body: run inputs carry base64 files, so the body may be large,
	// and only an authenticated caller gets one parsed (see middleware/body-limits).
	router.use(requireApiKey, ...largeJsonBody());

	// API V1
	// prompts
	router.get("/prompts", asyncHandler(controller.listPrompts.bind(controller)));
	router.post("/prompts", asyncHandler(controller.createPrompt.bind(controller)));
	router.get("/prompts/:id", asyncHandler(controller.getPrompt.bind(controller)));
	router.post("/prompts/run", asyncHandler(controller.runPrompt.bind(controller)));
	// Before `/prompts/:id`-shaped routes would matter, but after `/prompts/run` for the
	// same reason that one is where it is: Express matches in order, and `run` would
	// otherwise be read as an id.
	router.post("/prompts/:id/render", asyncHandler(controller.renderPrompt.bind(controller)));

	return router;
}
