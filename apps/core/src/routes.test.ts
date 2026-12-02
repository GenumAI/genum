import { describe, it, expect, afterEach, vi } from "vitest";
import express, { Router } from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const mockEnv = vi.hoisted(() => ({ INSTANCE_TYPE: "cloud" as "cloud" | "local" }));
vi.mock("@/utils/env", () => ({ isLocalInstance: () => mockEnv.INSTANCE_TYPE === "local" }));

// Every router factory is stubbed: this suite is about which routers get mounted, not what
// they do. The local one answers with a marker so a request reaching it is unmistakable.
const emptyRouter = () => Router();
vi.mock("./routers/LocalUserRouter", () => ({
	createLocalUserRouter: () => {
		const router = Router();
		router.post("/register", (_req, res) => {
			res.status(200).json({ reached: "local-auth" });
		});
		return router;
	},
}));
vi.mock("./routers/AuthRouter", () => ({ createAdminRouter: () => emptyRouter() }));
vi.mock("./routers/ApiV1Router", () => ({ createApiV1Router: () => emptyRouter() }));
vi.mock("./routers/UserRouter", () => ({ createUserRouter: () => emptyRouter() }));
vi.mock("./routers/PromptsRouter", () => ({ createPromptsRouter: () => emptyRouter() }));
vi.mock("./routers/TestcasesRouter", () => ({ createTestcasesRouter: () => emptyRouter() }));
vi.mock("./routers/OrganizationRouter", () => ({ createOrganizationRouter: () => emptyRouter() }));
vi.mock("./routers/ProjectRouter", () => ({ createProjectRouter: () => emptyRouter() }));
vi.mock("./routers/HelpersRouter", () => ({ createHelpersRouter: () => emptyRouter() }));
vi.mock("./routers/FileRouter", () => ({ createFileRouter: () => emptyRouter() }));
vi.mock("./routers/SystemRouter", () => ({ createSystemRouter: () => emptyRouter() }));
vi.mock("./routers/MailServiceRouter", () => ({ createMailServiceRouter: () => emptyRouter() }));
vi.mock("./routers/OtlpRouter", () => ({ createOtlpRouter: () => emptyRouter() }));
vi.mock("./auth/jwt", () => ({
	checkJwt: (_req: unknown, res: express.Response) => {
		res.status(401).json({ error: "Unauthorized" });
	},
}));
vi.mock("./auth/wizard", () => ({
	createAuthMiddleware: () => ({ context: () => [], requireSystemUser: (_req: unknown, _res: unknown, next: () => void) => next() }),
}));

import { setupRoutes } from "./routes";

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
	await close?.();
	close = undefined;
});

async function register(): Promise<Response> {
	const app = express();
	setupRoutes(app);
	const server = await new Promise<Server>((resolve) => {
		const s: Server = app.listen(0, "127.0.0.1", () => resolve(s));
	});
	close = () => new Promise<void>((resolve) => server.close(() => resolve()));
	const { port } = server.address() as AddressInfo;
	return fetch(`http://127.0.0.1:${port}/auth/local/register`, { method: "POST" });
}

describe("setupRoutes /auth/local", () => {
	it("serves password registration on a self-hosted instance", async () => {
		mockEnv.INSTANCE_TYPE = "local";

		const res = await register();

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ reached: "local-auth" });
	});

	// Cloud signs in through Auth0 only. A password account created here has an empty authID,
	// can never pass the cloud auth check, and still gets a personal organization and fires the
	// post-register webhook -- a junk account anyone could create (Sentry GENUM-BACK-1M).
	it("does not serve password registration on a cloud instance", async () => {
		mockEnv.INSTANCE_TYPE = "cloud";

		const res = await register();

		expect(res.status).not.toBe(200);
	});
});
