import type { Express } from "express";
import { createAuthMiddleware } from "./auth/wizard";
import { checkJwt } from "./auth/jwt";
import { createAdminRouter } from "./routers/AuthRouter";
import { createApiV1Router } from "./routers/ApiV1Router";
import { createUserRouter } from "./routers/UserRouter";
import { createPromptsRouter } from "./routers/PromptsRouter";
import { createTestcasesRouter } from "./routers/TestcasesRouter";
import { createOrganizationRouter } from "./routers/OrganizationRouter";
import { createProjectRouter } from "./routers/ProjectRouter";
import { createHelpersRouter } from "./routers/HelpersRouter";
import { createLocalUserRouter } from "./routers/LocalUserRouter";
import { createFileRouter } from "./routers/FileRouter";
import { createSystemRouter } from "./routers/SystemRouter";
import { createMailServiceRouter } from "./routers/MailServiceRouter";
import { createOtlpRouter } from "./routers/OtlpRouter";
import { isLocalInstance } from "@/utils/env";
import { largeJsonBody } from "./middleware/body-limits";

export function setupRoutes(app: Express): void {
	const w = createAuthMiddleware();

	// auth
	// Password accounts exist only on self-hosted instances. Cloud signs in through Auth0, and a
	// password account there has an empty authID that the cloud auth check never accepts -- yet
	// registering one still creates the user, its personal organization and the post-register
	// webhook. So on cloud these routes must not exist at all.
	if (isLocalInstance()) {
		app.use(`/auth/local`, createLocalUserRouter());
	}
	app.use(`/auth`, createAdminRouter());
	app.use(`/admin`, createAdminRouter());

	// api
	app.use(`/api/v1`, createApiV1Router());

	// service integrations (own bearer guard, no JWT)
	app.use(`/service/mail`, createMailServiceRouter());

	// OTLP trace ingest -- a customer's collector, authenticated by its project API key.
	// Must stay ABOVE `checkJwt`: a collector has no JWT and never will.
	app.use(`/api/public/otel`, createOtlpRouter());

	// secure only
	app.use(checkJwt); // check jwt token
	// Large JSON bodies are parsed only here, once the caller is authenticated and a
	// member of the project (see middleware/body-limits). Every other route below already
	// had its body parsed with the small default limit.
	const large = largeJsonBody();
	app.use(`/user`, ...w.context("user"), createUserRouter());
	app.use(`/prompts`, ...w.context("project"), ...large, createPromptsRouter());
	app.use(`/testcases`, ...w.context("project"), ...large, createTestcasesRouter());
	app.use(`/organization`, ...w.context("org"), createOrganizationRouter());
	app.use(`/project`, ...w.context("project"), createProjectRouter());
	app.use(`/helpers`, ...w.context("project"), ...large, createHelpersRouter());
	app.use(`/files`, ...w.context("project"), createFileRouter());
	app.use(`/system`, ...w.context("user"), w.requireSystemUser, createSystemRouter());
}
