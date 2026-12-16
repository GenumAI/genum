import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

vi.mock("@/utils/env", () => ({ isLocalInstance: () => false }));
vi.mock("@/utils/request-log", () => ({ requestLog: vi.fn() }));

const reached = vi.hoisted(() => ({ handlers: [] as string[] }));

// A handler that reports the size of the body it was given.
function echo(name: string) {
	return () => {
		const router = Router();
		router.post(/.*/, (req, res) => {
			reached.handlers.push(name);
			res.status(200).json({ bytes: JSON.stringify(req.body ?? null).length });
		});
		return router;
	};
}

vi.mock("./../routers/LocalUserRouter", () => ({ createLocalUserRouter: echo("local") }));
vi.mock("./../routers/AuthRouter", () => ({ createAdminRouter: echo("admin") }));
vi.mock("./../routers/UserRouter", () => ({ createUserRouter: echo("user") }));
vi.mock("./../routers/PromptsRouter", () => ({ createPromptsRouter: echo("prompts") }));
vi.mock("./../routers/TestcasesRouter", () => ({ createTestcasesRouter: echo("testcases") }));
vi.mock("./../routers/OrganizationRouter", () => ({ createOrganizationRouter: echo("org") }));
vi.mock("./../routers/ProjectRouter", () => ({ createProjectRouter: echo("project") }));
vi.mock("./../routers/HelpersRouter", () => ({ createHelpersRouter: echo("helpers") }));
vi.mock("./../routers/FileRouter", () => ({ createFileRouter: echo("files") }));
vi.mock("./../routers/SystemRouter", () => ({ createSystemRouter: echo("system") }));
vi.mock("./../routers/MailServiceRouter", () => ({ createMailServiceRouter: echo("mail") }));

// The real API v1 and OTLP routers, with their controllers stubbed and a fake key check.
vi.mock("@/controllers/apiv1.controller", () => ({
	ApiV1Controller: class {
		listPrompts() {}
		getPrompt() {}
		renderPrompt() {}
		createPrompt() {}
		runPrompt(req: Request, res: Response) {
			reached.handlers.push("apiv1");
			res.status(200).json({ bytes: JSON.stringify(req.body).length });
		}
	},
}));
vi.mock("@/controllers/otlp.controller", () => ({
	OtlpController: class {
		ingestTraces(req: Request, res: Response) {
			reached.handlers.push("otlp");
			res.status(200).json({ bytes: JSON.stringify(req.body).length });
		}
	},
}));
vi.mock("@/auth/apiKey", () => ({
	requireApiKey: (req: Request, _res: Response, next: NextFunction) =>
		req.headers.authorization === "Bearer good"
			? next()
			: next(Object.assign(new Error("Invalid API key"), { statusCode: 401 })),
}));

vi.mock("./../auth/jwt", () => ({
	checkJwt: (req: Request, res: Response, next: NextFunction) => {
		if (req.headers["x-test-auth"] === "ok") return next();
		res.status(401).json({ error: "Unauthorized" });
	},
}));
vi.mock("./../auth/wizard", () => ({
	createAuthMiddleware: () => ({
		context: () => [],
		requireSystemUser: (_req: unknown, _res: unknown, next: () => void) => next(),
	}),
}));

import { setupRoutes } from "../routes";
import { installBodyParsers, logSmallBodyRequest } from "./body-limits";

let server: Server;
let base: string;

beforeAll(async () => {
	const app = express();
	installBodyParsers(app);
	app.use(logSmallBodyRequest);
	setupRoutes(app);
	// Express recognises an error handler by its four parameters.
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	app.use((err: { statusCode?: number }, _req: Request, res: Response, _next: NextFunction) => {
		res.status(err.statusCode ?? 500).json({ error: "x" });
	});
	server = await new Promise<Server>((resolve) => {
		const s: Server = app.listen(0, "127.0.0.1", () => resolve(s));
	});
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

const MB = 1024 * 1024;
const jsonOf = (bytes: number) => JSON.stringify({ data: "x".repeat(bytes) });
// Not JSON: a parser that ran on it would answer 400, so a 401 proves it never ran.
const notJsonOf = (bytes: number) => `{${"x".repeat(bytes)}`;

async function post(path: string, body: string, headers: Record<string, string> = {}) {
	reached.handlers = [];
	const res = await fetch(`${base}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body,
	});
	return res.status;
}

describe("JSON body limits", () => {
	it.each([
		"/auth/new-user",
		"/admin/report",
		"/service/mail/anything",
		"/user/feedback",
		"/organization/members/invite",
	])("refuses a 2 MB body on %s with 413 before any handler", async (path) => {
		expect(await post(path, jsonOf(2 * MB))).toBe(413);
		expect(reached.handlers).toEqual([]);
	});

	it.each(["/prompts/1/run", "/testcases/1/run", "/helpers/prompt-tune"])(
		"does not parse the body of an unauthenticated request to %s",
		async (path) => {
			expect(await post(path, notJsonOf(5 * MB))).toBe(401);
			expect(reached.handlers).toEqual([]);
		},
	);

	it.each(["/api/v1/prompts/run", "/api/public/otel/v1/traces"])(
		"does not parse the body of %s without a valid API key",
		async (path) => {
			expect(await post(path, notJsonOf(5 * MB), { authorization: "Bearer bad" })).toBe(
				401,
			);
			expect(reached.handlers).toEqual([]);
		},
	);

	it.each(["/prompts/1/run", "/testcases/1/run", "/helpers/prompt-tune"])(
		"accepts a 5 MB body on %s once authenticated",
		async (path) => {
			expect(await post(path, jsonOf(5 * MB), { "x-test-auth": "ok" })).toBe(200);
			expect(reached.handlers).toHaveLength(1);
		},
	);

	it.each(["/api/v1/prompts/run", "/api/public/otel/v1/traces"])(
		"accepts a 5 MB body on %s with a valid API key",
		async (path) => {
			expect(await post(path, jsonOf(5 * MB), { authorization: "Bearer good" })).toBe(200);
			expect(reached.handlers).toHaveLength(1);
		},
	);

	it("still parses a small body on an ordinary authenticated route", async () => {
		expect(await post("/project/x", jsonOf(1000), { "x-test-auth": "ok" })).toBe(200);
	});

	it("refuses a body over 50 MB on an authenticated large route", async () => {
		expect(await post("/prompts/1/run", jsonOf(51 * MB), { "x-test-auth": "ok" })).toBe(413);
	});
});
