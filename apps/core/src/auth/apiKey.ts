import type { Request, RequestHandler } from "express";
import { db } from "@/database/db";
import { HttpError } from "@/utils/errors";
import { extractBearerToken } from "@/utils/http";

/**
 * Resolves a project API key from an `Authorization: Bearer <token>` header.
 *
 * Shared by every public surface that authenticates with a project key -- `/api/v1` and
 * OTLP ingest today. Deliberately one function and not one per surface: a second copy is
 * how one of them ends up missing a check the other got, and the check most likely to be
 * missed is the one that matters (a revoked key, a project since deleted).
 *
 * The status codes and messages are a public API's contract, unchanged from where this
 * lived in `apiv1.controller.ts`. A caller's collector reads them; do not reword them for
 * being terse.
 */
export async function resolveApiKey(authorizationHeader: string | undefined) {
	const apiKey = extractBearerToken(authorizationHeader);
	if (!apiKey) {
		throw new HttpError(
			401,
			"Invalid or missing Authorization header. Expected: Bearer <token>",
		);
	}

	const key = await db.project.getProjectApiKeyByToken(apiKey);
	if (!key) {
		throw new HttpError(401, "Invalid API key");
	}

	const project = await db.project.getProjectbyApiKeyById(key.id);
	if (!project) {
		throw new HttpError(404, "Project not found");
	}

	return { project, key };
}

type ApiKeyAuth = Awaited<ReturnType<typeof resolveApiKey>>;

/** What `requireApiKey` resolved, so the handler does not look the key up a second time. */
const resolvedByRequest = new WeakMap<Request, ApiKeyAuth>();

/**
 * Middleware: authenticates the project API key before anything reads the body, so the
 * large body parser of `/api/v1` and OTLP ingest only runs for a caller with a valid key.
 * A refused key is passed to the error handler with its usual status and message.
 */
export const requireApiKey: RequestHandler = (req, _res, next) => {
	resolveApiKey(req.headers.authorization).then(
		(auth) => {
			resolvedByRequest.set(req, auth);
			next();
		},
		(error) => next(error),
	);
};

/** The key `requireApiKey` resolved for this request, or a fresh lookup when it did not run. */
export async function resolveApiKeyFor(req: Request): Promise<ApiKeyAuth> {
	return resolvedByRequest.get(req) ?? resolveApiKey(req.headers.authorization);
}
