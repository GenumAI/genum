import { emailSchema } from "@/utils/email";
import { z } from "zod";

type RuntimeEnv = Record<string, string | undefined>;

export const EnvSchema = z.object({
	// Instance
	NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
	CORE_PORT: z.coerce.number().int().positive(),
	INSTANCE_TYPE: z.enum(["local", "cloud"]).default("local"),
	WORKER_MODE: z.enum(["inline", "off"]).default("inline"),
	AUTH_BCRYPT_ROUNDS: z.coerce.number().int().positive().default(10),
	// Rate limiting
	//
	// TRUST_PROXY_HOPS is how many reverse proxies sit in front of core. It stays 0 for the
	// shipped docker-compose topology, where core is reached directly. Put core behind a
	// TLS-terminating proxy without raising it and every caller arrives wearing the proxy's
	// address, which collapses all three limiters into one bucket for the whole deployment --
	// the eleventh login attempt by anyone, anywhere, would then be refused. It must be an exact
	// hop count and never `true`: express-rate-limit rejects a permissive setting outright,
	// because a client could otherwise forge X-Forwarded-For and evade the limiter entirely.
	TRUST_PROXY_HOPS: z.coerce.number().int().nonnegative().default(0),
	// Windows are milliseconds: 900000 is 15 minutes, 60000 is one minute.
	RATE_LIMIT_CREDENTIAL_WINDOW_MS: z.coerce.number().int().positive().default(900_000),
	RATE_LIMIT_CREDENTIAL_MAX: z.coerce.number().int().positive().default(10),
	RATE_LIMIT_API_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
	RATE_LIMIT_API_MAX: z.coerce.number().int().positive().default(600),
	RATE_LIMIT_GLOBAL_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
	RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().positive().default(1000),
	// Database
	DATABASE_URL: z.url(),
	// ClickHouse
	CLICKHOUSE_URL: z.url(),
	CLICKHOUSE_DB: z.string(),
	CLICKHOUSE_USER: z.string(),
	CLICKHOUSE_PASSWORD: z.string().optional(),
	// Days of run CONTENT (input/output/tool text) kept in ClickHouse. Unset = forever.
	// Lowering it deletes text permanently. Applied by the log-retention job.
	LOG_CONTENT_RETENTION_DAYS: z.coerce.number().int().min(7).max(3650).optional(),
	// Frontend
	FRONTEND_URL: z.url(),
	// Admin User
	// Shares the API's validator so the bootstrapped admin is stored in exactly the form a
	// later login normalizes to. Set `ADMIN_EMAIL=Jörg@Firma.de` against a plain `z.email()`
	// and the row is written as typed while the login lowercases -- the admin is locked out
	// of the instance they just created.
	ADMIN_EMAIL: emailSchema.optional().default("admin@admin.com"),
	ADMIN_PASSWORD: z.string().min(8).optional().default("changeme"),
	// Where operator alerts go (Genum-key and system-organization failures, a late worker job).
	// Not ADMIN_EMAIL, and not the system organization's members: its `SYSTEM_USER` and the
	// bootstrapped admin are accounts, not mailboxes anyone reads. Unset, operator alerts are
	// only logged.
	OPS_ALERT_EMAIL: emailSchema.optional(),
	// AI Provider
	OPENAI_KEY: z.string().optional(),
	ANTHROPIC_KEY: z.string().optional(),
	GEMINI_KEY: z.string().optional(),
	DEEPSEEK_KEY: z.string().optional(),
	// ------------------[CLOUD]------------------
	// Sentry
	CORE_SENTRY_DSN: z.url().optional(),
	CORE_SENTRY_ENABLED: z.stringbool().optional().default(false),
	CORE_SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().optional().default(1.0),
	SENTRY_ENVIRONMENT: z.string().optional(),
	// Auth0
	AUTH0_DOMAIN: z.string().optional(),
	AUTH0_CLIENT_ID: z.string().optional(),
	AUTH0_AUDIENCE: z.string().optional(),
	AUTH0_USERID_CLAIM: z.string().optional(),
	AUTH0_ACTION_APIKEY: z.string().optional(),
	MAIL_SERVICE_APIKEY: z.string().optional(),
	// Account closure, outbound leg. MAIL_ERASURE_APIKEY is deliberately NOT
	// MAIL_SERVICE_APIKEY: that one is the inbound key the mail service presents
	// to us. One shared value would make a leak of the onboarding key an
	// account-erasure capability, and leave neither key rotatable alone.
	// Unset on a local instance = the closure is local-only, which is correct:
	// there is no identity provider and no mail service to reach. Unset on a
	// cloud instance = the closure REFUSES, because the account also exists at
	// the identity provider and skipping it would leave the person able to log
	// in. See AccountClosureService.resolveReach.
	// Note removeEmptyEnvVariables() strips "" before parsing, so an empty value
	// reads as unset.
	MAIL_SERVICE_URL: z.url().optional(),
	MAIL_ERASURE_APIKEY: z.string().optional(),
	// Hooks
	WEBHOOK_USERNAME: z.string().optional().default(""),
	WEBHOOK_PASSWORD: z.string().optional().default(""),
	WEBHOOK_URL: z.url().optional().default(""),
	// S3 Storage
	S3_BUCKET: z.string().optional().default("genum"),
	S3_REGION: z.string().optional().default("us-east-1"), // default region for local MinIO
	S3_ACCESS_KEY_ID: z.string().optional().default("minio"),
	S3_SECRET_ACCESS_KEY: z.string().optional().default("miniosecret"),
	// S3_ENDPOINT: defaults to localhost:9090 for local dev
	// To use AWS S3 in production, set S3_ENDPOINT=undefined in your .env to override
	S3_ENDPOINT: z.preprocess((val) => {
		// Not set = use default for local dev
		if (val === undefined) return "http://localhost:9090";
		// Explicitly set to 'undefined' = default for AWS SDK
		if (val === "undefined") return undefined;
		// Custom value = use as-is
		return val;
	}, z.url().optional()),
	S3_FORCE_PATH_STYLE: z.coerce.boolean().optional().default(true),
	S3_PUBLIC_ENDPOINT: z.url().optional(),
});

// delete empty env variables from runtime env
const removeEmptyEnvVariables = (runtimeEnv: RuntimeEnv): RuntimeEnv => {
	for (const [key, value] of Object.entries(runtimeEnv)) {
		if (value === "") {
			delete runtimeEnv[key];
		}
	}
	return runtimeEnv;
};

// Avoid parsing env variables in docker build
export const env: z.infer<typeof EnvSchema> =
	process.env.DOCKER_BUILD === "1"
		? // biome-ignore lint/suspicious/noExplicitAny: env is empty in docker build
			(process.env as any)
		: EnvSchema.parse(removeEmptyEnvVariables(process.env));
