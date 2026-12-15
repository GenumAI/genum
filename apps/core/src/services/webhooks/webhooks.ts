import { env } from "@/env";
import axios from "axios";
import type { ErrorKind } from "@/services/logger";

/** An `ErrorKind`, or `worker_late` for the worker watching its own jobs. */
export type AlertKind = ErrorKind | "worker_late";

/**
 * One failure-alert event. `alertId` is `<incidentId>-<n>` and is resent unchanged after a
 * failed delivery or a crash between post and write, so the consumer must drop a repeat.
 */
export type OrgAlertData = {
	alertId: string;
	event: "opened" | "reminder" | "resolved";
	scope: "org" | "genum" | "system";
	organization?: { id: number; name: string };
	recipients: string[];
	vendor: string;
	kind: AlertKind;
	firstSeenAt: string;
	lastErrorAt: string;
	errorCount: number;
	successCount: number;
	prompts: { id: number; name: string; projectId: number }[];
	sample: string;
	stage: string;
};

type WebhookPayload =
	| {
			type: "orgInviteEmail";
			data: { to: string; url: string; organizationName: string };
	  }
	| {
			type: "sendFeedback";
			data: {
				type: string;
				subject: string;
				message: string;
				userID: number;
				userEmail: string;
				stage: string;
			};
	  }
	| {
			type: "accountClosureNotice";
			data: { to: string; stage: string };
	  }
	| { type: "orgAlert"; data: OrgAlertData }
	| {
			type: "postRegister";
			data: {
				id: number;
				email: string;
				name: string;
				created_at: string;
				ip?: string;
				geo?: string;
				stage: string;
			};
	  };

export type SendOpts = { signal?: AbortSignal };

const WEBHOOK_TIMEOUT_MS = 10_000;

async function send(payload: WebhookPayload, opts: SendOpts = {}) {
	if (!env.WEBHOOK_URL) return;

	const response = await axios.post(env.WEBHOOK_URL, payload, {
		auth: webhookAuth(),
		timeout: WEBHOOK_TIMEOUT_MS,
		signal: opts.signal,
	});

	return response.data;
}

async function sendEmail(to: string, url: string, organizationName: string, opts?: SendOpts) {
	return send({ type: "orgInviteEmail", data: { to, url, organizationName } }, opts);
}

async function sendFeedback(
	feedback: {
		type: string;
		subject: string;
		message: string;
		userID: number;
		userEmail: string;
		stage: string;
	},
	opts?: SendOpts,
) {
	return send({ type: "sendFeedback", data: feedback }, opts);
}

/**
 * Tell a person their account is being closed, while the address is still theirs.
 *
 * Sent BEFORE anything is written, for two reasons. The tombstone overwrites
 * `User.email` with `erased-<id>@erased.invalid`, so afterwards there is nobody
 * left to write to; and a closure has no grace period, so this notice cannot
 * undo anything — it is how a person finds out an account was destroyed without
 * them, which only works if it goes out.
 *
 * Best-effort, like `postRegister` and unlike `sendEmail`. A closure that aborted
 * because a notification failed would be the worse outcome: the caller reports
 * whether this landed, so a failure is visible without being able to strand a
 * half-closed account.
 */
async function accountClosureNotice(
	notice: { to: string; stage: string },
	opts?: SendOpts,
): Promise<boolean> {
	// `send` returns early on an unset WEBHOOK_URL without throwing, so a bare
	// try/catch would report a delivered notice on a self-hosted instance that has
	// no consumer at all — the exact silent success this feature exists to prevent.
	if (!env.WEBHOOK_URL) return false;
	try {
		await send({ type: "accountClosureNotice", data: notice }, opts);
		return true;
	} catch (error) {
		console.error("accountClosureNotice failed:", error);
		return false;
	}
}

/**
 * Post one failure-alert event and report whether it was delivered. The job writes incident
 * state only on `true`, so a `false` is retried on its next run under the same `alertId`.
 */
async function orgAlert(data: OrgAlertData, opts?: SendOpts): Promise<boolean> {
	// The spec requires that an unset WEBHOOK_URL never reads as "sent": `send` returns
	// silently there, and reporting that as delivered would mark every alert of a
	// self-hosted instance as handled while nobody was told.
	if (!env.WEBHOOK_URL) return false;
	try {
		await send({ type: "orgAlert", data }, opts);
		return true;
	} catch (error) {
		console.error("orgAlert failed:", error);
		return false;
	}
}

async function postRegister(
	user: {
		id: number;
		email: string;
		name: string;
		created_at: string;
		ip?: string;
		geo?: string;
		stage: string;
	},
	opts?: SendOpts,
) {
	try {
		await send({ type: "postRegister", data: user }, opts);
	} catch (error) {
		console.error(error);
	}
}

function webhookAuth() {
	return {
		username: env.WEBHOOK_USERNAME,
		password: env.WEBHOOK_PASSWORD,
	};
}

export const webhooks = {
	sendEmail,
	sendFeedback,
	postRegister,
	accountClosureNotice,
	orgAlert,
};
