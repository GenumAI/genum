import express, { type Express, type RequestHandler } from "express";
import { requestLog } from "@/utils/request-log";

/**
 * JSON body limits. No caller who has not authenticated can make core buffer and parse a
 * large body.
 *
 * Every route gets a small limit, applied up front, EXCEPT the routes whose real payloads
 * are large (long prompts and run inputs, chat histories, base64 files in the public API,
 * OTLP span batches). Those are skipped here and parsed with `largeJsonBody` only after
 * their own authentication has run: `checkJwt` plus the project context for UI routes, the
 * API key for `/api/v1` and OTLP. An unauthenticated request to one of them is refused
 * before its body is read.
 *
 * File and audio uploads are multipart and go through multer, not these parsers.
 */

export const SMALL_BODY_LIMIT = "1mb";
export const LARGE_BODY_LIMIT = "50mb";

/** Prefixes whose bodies are parsed by `largeJsonBody`, after authentication. */
export const LARGE_BODY_PREFIXES = [
	"/api/v1",
	"/api/public/otel",
	"/prompts",
	"/testcases",
	"/helpers",
] as const;

export function isLargeBodyRoute(path: string): boolean {
	return LARGE_BODY_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * Parses JSON bodies up to `SMALL_BODY_LIMIT`, and leaves large-body routes untouched
 * for `largeJsonBody` to parse later. A parser that has already run makes later ones
 * no-ops, so the scoped, smaller parsers mounted ahead of this one keep their limits.
 */
export function smallJsonBody(): RequestHandler {
	const parse = express.json({ limit: SMALL_BODY_LIMIT });
	return (req, res, next) => {
		if (isLargeBodyRoute(req.path)) return next();
		parse(req, res, next);
	};
}

/**
 * Mounts the JSON parsers that run before routing. The unauthenticated surfaces carry
 * credentials and small JSON documents. The first parser to run wins, so each scoped parser
 * shrinks the limit for its prefix and the default one then leaves those requests alone.
 */
export function installBodyParsers(app: Express): void {
	app.use("/auth/local", express.json({ limit: "100kb" }));
	app.use("/auth", express.json({ limit: SMALL_BODY_LIMIT }));
	app.use("/admin", express.json({ limit: SMALL_BODY_LIMIT }));
	app.use("/service/mail", express.json({ limit: SMALL_BODY_LIMIT }));
	app.use(smallJsonBody());
}

/**
 * The request line for every route `smallJsonBody` parsed. Large-body routes are logged
 * by `largeJsonBody` instead, once their body exists, so the line still shows it.
 */
export const logSmallBodyRequest: RequestHandler = (req, _res, next) => {
	if (!isLargeBodyRoute(req.path)) requestLog(req);
	next();
};

/** Parses up to `LARGE_BODY_LIMIT`, then logs the request. Mount after authentication. */
export function largeJsonBody(): RequestHandler[] {
	return [
		express.json({ limit: LARGE_BODY_LIMIT }),
		(req, _res, next) => {
			requestLog(req);
			next();
		},
	];
}
