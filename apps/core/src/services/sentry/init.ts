import * as Sentry from "@sentry/node";
import { env } from "@/env";
import { VERSION } from "@/constants/VERSION";
import { stripRequestLogBody } from "@/utils/request-log";

/** Headers that identify a session or carry a credential. */
const DROPPED_HEADERS = new Set(["authorization", "cookie"]);

/**
 * Request bodies are customer content (a prompt run carries the email being processed),
 * so none of it goes to Sentry. `maxIncomingRequestBodySize: "none"` already stops the
 * body being captured; this is the second line, for anything that attaches one anyway.
 */
function scrubEvent<T extends Sentry.Event>(event: T): T {
	const request = event.request;
	if (request) {
		delete request.data;
		delete request.cookies;
		if (request.headers) {
			for (const name of Object.keys(request.headers)) {
				if (DROPPED_HEADERS.has(name.toLowerCase())) {
					delete request.headers[name];
				}
			}
		}
	}
	return event;
}

/**
 * Console breadcrumbs carry every `console.log` line, request-log lines and their bodies
 * included. A copy is returned: `data.arguments` is the array the console call was given.
 */
function scrubBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb {
	if (breadcrumb.category !== "console" || typeof breadcrumb.message !== "string") {
		return breadcrumb;
	}
	const message = stripRequestLogBody(breadcrumb.message);
	if (message === breadcrumb.message) {
		return breadcrumb;
	}
	return { ...breadcrumb, message, data: { ...breadcrumb.data, arguments: [message] } };
}

function scrubLog(log: Sentry.Log): Sentry.Log {
	return typeof log.message === "string"
		? { ...log, message: stripRequestLogBody(log.message) }
		: log;
}

/**
 * Initialize Sentry instrumentation for error tracking and logging.
 * Only initializes in production environment when SENTRY_DSN is provided.
 */
export function initializeSentry(): void {
	if (env.CORE_SENTRY_ENABLED && env.CORE_SENTRY_DSN) {
		Sentry.init({
			dsn: env.CORE_SENTRY_DSN,
			release: VERSION,
			environment: env.SENTRY_ENVIRONMENT,
			enableLogs: true,
			integrations: [
				Sentry.consoleLoggingIntegration({ levels: ["log", "warn", "error"] }),
				Sentry.httpIntegration({ maxIncomingRequestBodySize: "none" }),
			],
			beforeSend: scrubEvent,
			beforeBreadcrumb: scrubBreadcrumb,
			beforeSendLog: scrubLog,
			tracesSampleRate: env.CORE_SENTRY_TRACES_SAMPLE_RATE,
		});
		console.log("Sentry initialized successfully");
	}
}

/**
 * Helper function to capture exceptions in Sentry.
 * Only sends to Sentry if Sentry is enabled and configured.
 *
 * @param error - The error to capture
 * @param tags - Optional tags to attach to the error
 */
export function captureSentryException(error: unknown, tags?: Record<string, string>): void {
	if (!env.CORE_SENTRY_ENABLED || !env.CORE_SENTRY_DSN) {
		return;
	}

	const sentryError = error instanceof Error ? error : new Error(String(error));

	Sentry.captureException(sentryError, {
		tags: tags || {},
	});
}

export function captureSentryMessage(message: string, tags?: Record<string, string>): void {
	if (!env.CORE_SENTRY_ENABLED || !env.CORE_SENTRY_DSN) {
		return;
	}

	Sentry.captureMessage(message, {
		tags: tags || {},
	});
}
